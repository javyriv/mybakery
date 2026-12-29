const express = require('express');
const router = express.Router();
const { query, get, run, transaction } = require('../database/db');
const { getLocalToday, getLocalDayOffset } = require('../utils/dateHelper');
const {
    getDefaultAssociationCommissionPct,
    buildAssociationMap,
    resolveOrderSaleMeta,
    orderMatchesAssociation
} = require('../utils/orderSaleHelper');

// Helper para calcular filtro de fechas reutilizable
function buildDateFilter(paramsObj) {
    const { period, start_date, end_date, date } = paramsObj || {};
    const today = getLocalToday();
    let dateClause = '';
    const dateParams = [];

    if (date) {
        dateClause = ' AND o.delivery_date = ?';
        dateParams.push(date);
    } else if (start_date && end_date) {
        dateClause = ' AND o.delivery_date BETWEEN ? AND ?';
        dateParams.push(start_date, end_date);
    } else if (start_date) {
        dateClause = ' AND o.delivery_date >= ?';
        dateParams.push(start_date);
    } else if (end_date) {
        dateClause = ' AND o.delivery_date <= ?';
        dateParams.push(end_date);
    } else if (period === 'today') {
        dateClause = ' AND o.delivery_date = ?';
        dateParams.push(today);
    } else if (period === 'week') {
        const weekAgo = getLocalDayOffset(-7);
        dateClause = ' AND o.delivery_date >= ?';
        dateParams.push(weekAgo);
    } else if (period === 'month') {
        const now = new Date();
        const y = now.getFullYear(), m = now.getMonth() + 1;
        const firstDay = `${y}-${String(m).padStart(2, '0')}-01`;
        const lastDay = `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
        dateClause = ' AND o.delivery_date BETWEEN ? AND ?';
        dateParams.push(firstDay, lastDay);
    } else if (period === 'prev_month') {
        const now = new Date();
        const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const py = prev.getFullYear(), pm = prev.getMonth() + 1;
        const firstDay = `${py}-${String(pm).padStart(2, '0')}-01`;
        const lastDay = `${py}-${String(pm).padStart(2, '0')}-${String(new Date(py, pm, 0).getDate()).padStart(2, '0')}`;
        dateClause = ' AND o.delivery_date BETWEEN ? AND ?';
        dateParams.push(firstDay, lastDay);
    }
    return { dateClause, dateParams };
}

// Listar todas las asociaciones con resumen de clientes y ventas
router.get('/', (req, res) => {
    try {
        const associations = query(`
            SELECT * FROM associations ORDER BY name ASC
        `);
        const assocMap = buildAssociationMap(associations);
        const defaultPct = getDefaultAssociationCommissionPct(get);

        const allCustomers = query(`
            SELECT id, name, client_type, association_id, association_name, association_commission_pct
            FROM customers
        `);
        const customerById = {};
        for (const c of allCustomers) customerById[String(c.id)] = c;

        const orders = query(`
            SELECT id, customer_id, status, total_amount, total_paid, sale_type, association_id, association_name, association_commission_pct
            FROM orders
            WHERE status != 'CANCELADO'
        `).map(o => {
            const cust = customerById[String(o.customer_id)];
            const meta = resolveOrderSaleMeta(o, cust, assocMap, defaultPct);
            return { ...o, ...meta };
        });

        const enriched = associations.map(a => {
            const assocOrders = orders.filter(o => orderMatchesAssociation(o, a));
            const profileClients = allCustomers.filter(c =>
                (c.client_type || 'VENTA_DIRECTA') === 'ASOCIACION' &&
                ((c.association_id !== null && String(c.association_id) === String(a.id)) ||
                 (!c.association_id && c.association_name && c.association_name.trim().toLowerCase() === a.name.trim().toLowerCase()))
            );
            const uniqueClientIds = new Set([
                ...profileClients.map(c => String(c.id)),
                ...assocOrders.map(o => String(o.customer_id))
            ]);

            let totalPurchases = 0;
            let totalPaid = 0;
            let pendingBalance = 0;
            let totalCommission = 0;

            for (const o of assocOrders) {
                const amt = parseFloat(o.total_amount) || 0;
                const pd = parseFloat(o.total_paid) || 0;
                const pct = parseFloat(o.effective_commission_pct) || 0;
                totalPurchases += amt;
                totalPaid += pd;
                pendingBalance += Math.max(0, amt - pd);
                totalCommission += amt * (pct / 100);
            }

            return {
                ...a,
                commission_pct: parseFloat(a.commission_pct) || 0,
                clients_count: uniqueClientIds.size,
                total_orders: assocOrders.length,
                total_purchases: Math.round(totalPurchases * 100) / 100,
                total_paid: Math.round(totalPaid * 100) / 100,
                pending_balance: Math.round(pendingBalance * 100) / 100,
                total_commission: Math.round(totalCommission * 100) / 100,
                net_bakery_amount: Math.round((totalPurchases - totalCommission) * 100) / 100
            };
        });

        res.json(enriched);
    } catch (err) {
        console.error('Error listando asociaciones:', err);
        res.status(500).json({ error: 'Error al consultar asociaciones' });
    }
});

// Estado de cuenta / liquidación completa de una asociación específica por período
router.get('/:id/statement', (req, res) => {
    try {
        const { id } = req.params;
        const { debt_filter } = req.query;
        const association = get('SELECT * FROM associations WHERE id = ?', [id]);
        if (!association) {
            return res.status(404).json({ error: 'Asociación no encontrada' });
        }

        const assocPct = parseFloat(association.commission_pct) || 0;
        const { dateClause, dateParams } = buildDateFilter(req.query);
        const assocMap = buildAssociationMap(query('SELECT * FROM associations'));
        const defaultPct = getDefaultAssociationCommissionPct(get);

        // Obtener todos los clientes para resolver pedidos heredados y pedidos explícitos de esta asociación
        const allCustomers = query('SELECT * FROM customers ORDER BY name ASC');
        const customerById = {};
        for (const c of allCustomers) customerById[String(c.id)] = c;

        // Obtener todos los pedidos del período y filtrar los que correspondan a esta asociación
        const periodOrdersRaw = query(`
            SELECT 
                o.id,
                o.order_number,
                o.customer_id,
                o.delivery_date,
                o.delivery_time,
                o.delivery_type,
                o.status,
                o.payment_status,
                o.total_amount,
                o.total_paid,
                ROUND(o.total_amount - o.total_paid, 2) as balance,
                o.notes,
                o.sale_type,
                o.association_id,
                o.association_name,
                o.association_commission_pct,
                c.name as customer_name,
                c.phone as customer_phone
            FROM orders o
            JOIN customers c ON o.customer_id = c.id
            WHERE 1=1 ${dateClause}
            ORDER BY o.delivery_date DESC, o.delivery_time DESC, o.id DESC
        `, dateParams);

        let orders = periodOrdersRaw
            .map(o => {
                const cust = customerById[String(o.customer_id)];
                const meta = resolveOrderSaleMeta(o, cust, assocMap, defaultPct);
                return {
                    ...o,
                    sale_type: meta.sale_type,
                    association_id: meta.association_id,
                    association_name: meta.association_name,
                    effective_commission_pct: meta.effective_commission_pct,
                    order_commission: o.status !== 'CANCELADO'
                        ? Math.round((o.total_amount || 0) * ((meta.effective_commission_pct || 0) / 100) * 100) / 100
                        : 0
                };
            })
            .filter(o => orderMatchesAssociation(o, association));

        if (orders.length > 0) {
            const orderIds = orders.map(o => o.id);
            const oPlaceholders = orderIds.map(() => '?').join(',');
            const items = query(`
                SELECT oi.id, oi.order_id, oi.product_id, oi.quantity, oi.unit_price, oi.subtotal, p.name as product_name
                FROM order_items oi
                JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id IN (${oPlaceholders})
            `, orderIds);
            const itemsByOrder = {};
            for (const it of items) {
                if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
                itemsByOrder[it.order_id].push(it);
            }
            for (const o of orders) {
                o.items = itemsByOrder[o.id] || [];
            }
        }

        // Incluir clientes vinculados por perfil O que hayan hecho pedidos a través de esta asociación en el período
        const orderCustomerIds = new Set(orders.map(o => String(o.customer_id)));
        const allAssocClients = allCustomers.filter(c => {
            const profileMatch = (c.client_type || 'VENTA_DIRECTA') === 'ASOCIACION' && (
                (c.association_id !== null && String(c.association_id) === String(id)) ||
                (!c.association_id && c.association_name && c.association_name.trim().toLowerCase() === association.name.trim().toLowerCase())
            );
            return profileMatch || orderCustomerIds.has(String(c.id));
        });

        // Enriquecer cada cliente con sus ventas y comisión correspondiente (calculada por pedido)
        let clientSummaries = allAssocClients.map(c => {
            const cOrders = orders.filter(o => o.customer_id === c.id && o.status !== 'CANCELADO');
            const totalOrders = cOrders.length;
            const totalPurchases = Math.round(cOrders.reduce((s, o) => s + (o.total_amount || 0), 0) * 100) / 100;
            const totalPaid = Math.round(cOrders.reduce((s, o) => s + (o.total_paid || 0), 0) * 100) / 100;
            const pendingBalance = Math.round(cOrders.reduce((s, o) => s + Math.max(0, (o.total_amount || 0) - (o.total_paid || 0)), 0) * 100) / 100;
            const commissionAmount = Math.round(cOrders.reduce((s, o) => s + (o.order_commission || 0), 0) * 100) / 100;
            const effPct = totalPurchases > 0
                ? Math.round(((commissionAmount / totalPurchases) * 100) * 10) / 10
                : assocPct;
            const netBakeryAmount = Math.round((totalPurchases - commissionAmount) * 100) / 100;
            const unpaidDates = cOrders
                .filter(o => ((o.total_amount || 0) - (o.total_paid || 0)) > 0.01)
                .map(o => ({
                    order_id: o.id,
                    order_number: o.order_number,
                    delivery_date: o.delivery_date,
                    total_amount: o.total_amount,
                    total_paid: o.total_paid,
                    balance: Math.round((o.total_amount - o.total_paid) * 100) / 100
                }));

            return {
                id: c.id,
                name: c.name,
                phone: c.phone || '',
                email: c.email || '',
                address: c.address || '',
                effective_commission_pct: effPct,
                total_orders: totalOrders,
                total_purchases: totalPurchases,
                total_paid: totalPaid,
                pending_balance: pendingBalance,
                association_commission_amount: commissionAmount,
                net_bakery_amount: netBakeryAmount,
                unpaid_dates: unpaidDates
            };
        });

        if (debt_filter === 'with_debt') {
            clientSummaries = clientSummaries.filter(c => c.pending_balance > 0.01);
        } else if (debt_filter === 'paid') {
            clientSummaries = clientSummaries.filter(c => c.total_orders > 0 && c.pending_balance <= 0.01);
        }

        const includedClientIds = new Set(clientSummaries.map(c => String(c.id)));
        const filteredOrders = orders.filter(o => includedClientIds.has(String(o.customer_id)));

        clientSummaries.sort((a, b) => {
            if (b.total_purchases !== a.total_purchases) return b.total_purchases - a.total_purchases;
            return a.name.localeCompare(b.name);
        });

        const totalPurchases = Math.round(clientSummaries.reduce((s, c) => s + c.total_purchases, 0) * 100) / 100;
        const totalPaid = Math.round(clientSummaries.reduce((s, c) => s + c.total_paid, 0) * 100) / 100;
        const pendingBalance = Math.round(clientSummaries.reduce((s, c) => s + c.pending_balance, 0) * 100) / 100;
        const totalCommission = Math.round(clientSummaries.reduce((s, c) => s + c.association_commission_amount, 0) * 100) / 100;

        res.json({
            association: {
                ...association,
                commission_pct: assocPct
            },
            summary: {
                total_clients: clientSummaries.length,
                active_clients: clientSummaries.filter(c => c.total_orders > 0).length,
                clients_with_debt: clientSummaries.filter(c => c.pending_balance > 0.01).length,
                total_orders: clientSummaries.reduce((s, c) => s + c.total_orders, 0),
                total_purchases: totalPurchases,
                total_paid: totalPaid,
                pending_balance: pendingBalance,
                commission_pct: assocPct,
                total_commission_amount: totalCommission,
                net_bakery_amount: Math.round((totalPurchases - totalCommission) * 100) / 100
            },
            clients: clientSummaries,
            orders: filteredOrders
        });
    } catch (err) {
        console.error('Error generando estado de cuenta de asociación:', err);
        res.status(500).json({ error: 'Error al generar estado de cuenta de la asociación' });
    }
});

// Crear nueva asociación
router.post('/', (req, res) => {
    try {
        const { name, contact_name, phone, email, commission_pct, notes } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ error: 'El nombre de la asociación es obligatorio' });
        }

        const pct = (commission_pct !== undefined && commission_pct !== '' && commission_pct !== null)
            ? parseFloat(commission_pct)
            : 10;
        if (isNaN(pct) || pct < 0 || pct > 100) {
            return res.status(400).json({ error: 'El porcentaje de retribución debe estar entre 0 y 100' });
        }

        const result = run(`
            INSERT INTO associations (name, contact_name, phone, email, commission_pct, notes)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [
            name.trim(),
            contact_name ? contact_name.trim() : '',
            phone ? phone.trim() : '',
            email ? email.trim() : '',
            pct,
            notes ? notes.trim() : ''
        ]);

        const created = get('SELECT * FROM associations WHERE id = ?', [result.lastInsertRowid]);
        res.status(201).json(created);
    } catch (err) {
        console.error('Error creando asociación:', err);
        res.status(500).json({ error: 'Error al guardar la asociación' });
    }
});

// Actualizar asociación existente
router.put('/:id', (req, res) => {
    try {
        const { id } = req.params;
        const { name, contact_name, phone, email, commission_pct, notes } = req.body;

        const current = get('SELECT * FROM associations WHERE id = ?', [id]);
        if (!current) {
            return res.status(404).json({ error: 'Asociación no encontrada' });
        }

        const newName = name ? name.trim() : current.name;
        const newPct = (commission_pct !== undefined && commission_pct !== '' && commission_pct !== null)
            ? parseFloat(commission_pct)
            : current.commission_pct;
        if (isNaN(newPct) || newPct < 0 || newPct > 100) {
            return res.status(400).json({ error: 'El porcentaje de retribución debe estar entre 0 y 100' });
        }

        transaction(() => {
            run(`
                UPDATE associations
                SET name = ?, contact_name = ?, phone = ?, email = ?, commission_pct = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            `, [
                newName,
                contact_name !== undefined ? contact_name.trim() : current.contact_name,
                phone !== undefined ? phone.trim() : current.phone,
                email !== undefined ? email.trim() : current.email,
                newPct,
                notes !== undefined ? notes.trim() : current.notes,
                id
            ]);

            // Mantener sincronizado el nombre en clientes asignados a esta asociación
            run(`UPDATE customers SET association_name = ? WHERE association_id = ?`, [newName, id]);
        });

        const updated = get('SELECT * FROM associations WHERE id = ?', [id]);
        res.json(updated);
    } catch (err) {
        console.error('Error actualizando asociación:', err);
        res.status(500).json({ error: 'Error al actualizar la asociación' });
    }
});

// Eliminar asociación
router.delete('/:id', (req, res) => {
    try {
        const { id } = req.params;
        const assoc = get('SELECT * FROM associations WHERE id = ?', [id]);
        if (!assoc) {
            return res.status(404).json({ error: 'Asociación no encontrada' });
        }

        transaction(() => {
            run('UPDATE customers SET association_id = NULL WHERE association_id = ?', [id]);
            run('DELETE FROM associations WHERE id = ?', [id]);
        });

        res.json({ message: `Asociación '${assoc.name}' eliminada con éxito` });
    } catch (err) {
        console.error('Error eliminando asociación:', err);
        res.status(500).json({ error: 'Error al eliminar la asociación' });
    }
});

module.exports = router;
