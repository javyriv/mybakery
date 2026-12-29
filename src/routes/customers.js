const express = require('express');
const router = express.Router();
const { query, get, run, transaction } = require('../database/db');
const { getLocalToday, getLocalDayOffset } = require('../utils/dateHelper');
const {
    getDefaultAssociationCommissionPct: helperDefaultPct,
    buildAssociationMap,
    resolveOrderSaleMeta,
    orderMatchesAssociation
} = require('../utils/orderSaleHelper');

// Helper: obtener porcentaje por defecto de retribución a asociación desde settings
function getDefaultAssociationCommissionPct() {
    try {
        const row = get("SELECT value FROM settings WHERE key = 'association_commission_pct'");
        if (row && row.value !== undefined && row.value !== '') {
            const parsed = parseFloat(row.value);
            if (!isNaN(parsed) && parsed >= 0) return parsed;
        }
    } catch (e) {}
    return 10;
}

function resolveClientCommissionPct(customer, defaultPct, assocMap = {}) {
    const cType = customer.client_type || 'VENTA_DIRECTA';
    if (cType !== 'ASOCIACION') return 0;
    // 1. Override propio del cliente si fue especificado
    if (customer.association_commission_pct !== null && customer.association_commission_pct !== undefined && customer.association_commission_pct !== '') {
        const parsed = parseFloat(customer.association_commission_pct);
        if (!isNaN(parsed) && parsed >= 0) return parsed;
    }
    // 2. Porcentaje de la asociación vinculada
    if (customer.association_id && assocMap[String(customer.association_id)]) {
        const aPct = parseFloat(assocMap[String(customer.association_id)].commission_pct);
        if (!isNaN(aPct) && aPct >= 0) return aPct;
    }
    // 3. Porcentaje global por defecto
    return defaultPct;
}

// Listar clientes con resumen financiero (pedidos, facturado, adeudado, clasificación y retribución)
router.get('/', (req, res) => {
    try {
        const defaultAssocPct = getDefaultAssociationCommissionPct();
        const assocRows = query('SELECT * FROM associations');
        const assocMap = {};
        for (const a of assocRows) assocMap[String(a.id)] = a;

        // Listar clientes con totales calculados por pedido (soportando Venta Directa y Asociación por pedido)
        const allCustomersRaw = query(`
            SELECT 
                c.id, c.name, c.phone, c.email, c.address, c.notes,
                COALESCE(c.client_type, 'VENTA_DIRECTA') as client_type,
                c.association_id,
                COALESCE(c.association_name, '') as association_name,
                c.association_commission_pct,
                c.created_at
            FROM customers c
        `);
        const allOrdersRaw = query(`
            SELECT id, customer_id, status, total_amount, total_paid, sale_type, association_id, association_name, association_commission_pct
            FROM orders
        `);
        const ordersByCustomer = {};
        for (const o of allOrdersRaw) {
            if (!ordersByCustomer[o.customer_id]) ordersByCustomer[o.customer_id] = [];
            ordersByCustomer[o.customer_id].push(o);
        }

        const customers = allCustomersRaw.map(c => {
            const linkedAssoc = c.association_id ? assocMap[String(c.association_id)] : null;
            const resolvedAssocName = linkedAssoc ? linkedAssoc.name : (c.association_name || '');
            const effectivePct = resolveClientCommissionPct(c, defaultAssocPct, assocMap);
            const cOrders = ordersByCustomer[c.id] || [];
            const activeOrders = cOrders.filter(o => o.status !== 'CANCELADO');
            const totalPurchases = Math.round(activeOrders.reduce((s, o) => s + (o.total_amount || 0), 0) * 100) / 100;
            const totalPaid = Math.round(activeOrders.reduce((s, o) => s + (o.total_paid || 0), 0) * 100) / 100;
            const pendingBalance = Math.round(activeOrders.reduce((s, o) => s + Math.max(0, (o.total_amount || 0) - (o.total_paid || 0)), 0) * 100) / 100;
            let commissionAmt = 0;
            for (const o of activeOrders) {
                const meta = resolveOrderSaleMeta(o, c, assocMap, defaultAssocPct);
                if (meta.sale_type === 'ASOCIACION' && meta.effective_commission_pct > 0) {
                    commissionAmt += (o.total_amount || 0) * (meta.effective_commission_pct / 100);
                }
            }
            commissionAmt = Math.round(commissionAmt * 100) / 100;
            return {
                ...c,
                association_name: resolvedAssocName,
                association_phone: linkedAssoc ? linkedAssoc.phone : '',
                association_email: linkedAssoc ? linkedAssoc.email : '',
                effective_commission_pct: effectivePct,
                total_orders: cOrders.length,
                total_purchases: totalPurchases,
                total_paid: totalPaid,
                pending_balance: pendingBalance,
                association_commission_amount: commissionAmt,
                net_bakery_amount: Math.round((totalPurchases - commissionAmt) * 100) / 100
            };
        }).sort((a, b) => (b.pending_balance - a.pending_balance) || a.name.localeCompare(b.name));
        res.json(customers);
    } catch (err) {
        console.error('Error listando clientes:', err);
        res.status(500).json({ error: 'Error al consultar directorio de clientes' });
    }
});

// Reporte de estatus / estado de cuenta de clientes filtrable por tiempo, mes, rango, clasificación y asociación
router.get('/report/status', (req, res) => {
    try {
        const { customer_id, period, start_date, end_date, date, debt_filter, client_type, association_id } = req.query;
        const defaultAssocPct = getDefaultAssociationCommissionPct();
        const assocRows = query('SELECT * FROM associations');
        const assocMap = {};
        for (const a of assocRows) assocMap[String(a.id)] = a;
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
            const firstDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
            const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
            const endOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
            dateClause = ' AND o.delivery_date BETWEEN ? AND ?';
            dateParams.push(firstDay, endOfMonth);
        } else if (period === 'prev_month') {
            const now = new Date();
            const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const py = prevDate.getFullYear();
            const pm = prevDate.getMonth() + 1;
            const lastDay = new Date(py, pm, 0).getDate();
            const firstDay = `${py}-${String(pm).padStart(2, '0')}-01`;
            const endOfMonth = `${py}-${String(pm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
            dateClause = ' AND o.delivery_date BETWEEN ? AND ?';
            dateParams.push(firstDay, endOfMonth);
        }

        // Obtener clientes base (cuando filtramos por tipo o asociación, evaluamos los pedidos también)
        let customersSql = 'SELECT * FROM customers WHERE 1=1';
        const custParams = [];
        if (customer_id) {
            customersSql += ' AND id = ?';
            custParams.push(customer_id);
        }
        customersSql += ' ORDER BY name ASC';
        const allCustomersList = query(customersSql, custParams);
        const customerById = {};
        for (const c of allCustomersList) customerById[String(c.id)] = c;

        // Obtener pedidos dentro del período
        let ordersSql = `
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
                o.created_at,
                c.name as customer_name,
                c.phone as customer_phone
            FROM orders o
            JOIN customers c ON o.customer_id = c.id
            WHERE 1=1 ${dateClause}
        `;
        const orderParams = [...dateParams];
        if (customer_id) {
            ordersSql += ' AND o.customer_id = ?';
            orderParams.push(customer_id);
        }
        ordersSql += ' ORDER BY o.delivery_date DESC, o.delivery_time DESC, o.id DESC';
        let orders = query(ordersSql, orderParams).map(o => {
            const cust = customerById[String(o.customer_id)];
            const meta = resolveOrderSaleMeta(o, cust, assocMap, defaultAssocPct);
            const comm = o.status !== 'CANCELADO' && meta.sale_type === 'ASOCIACION' && meta.effective_commission_pct > 0
                ? Math.round((o.total_amount || 0) * (meta.effective_commission_pct / 100) * 100) / 100
                : 0;
            return {
                ...o,
                sale_type: meta.sale_type,
                association_id: meta.association_id,
                association_name: meta.association_name,
                effective_commission_pct: meta.effective_commission_pct,
                order_commission: comm
            };
        });

        // Filtrar pedidos según clasificación / asociación cuando aplique
        const targetAssoc = (association_id && association_id !== 'all') ? assocMap[String(association_id)] : null;
        if (targetAssoc) {
            orders = orders.filter(o => orderMatchesAssociation(o, targetAssoc));
        } else if (association_id && association_id !== 'all') {
            orders = orders.filter(o => o.sale_type === 'ASOCIACION' && String(o.association_id) === String(association_id));
        } else if (client_type && client_type !== 'all') {
            orders = orders.filter(o => o.sale_type === client_type);
        }

        // Determinar clientes visibles: si hay filtro de asociación o tipo, incluir clientes con perfil coincidente o con pedidos coincidentes
        const custIdsWithMatchingOrders = new Set(orders.filter(o => o.status !== 'CANCELADO').map(o => String(o.customer_id)));
        const customersList = allCustomersList.filter(c => {
            if (customer_id) return true;
            if (targetAssoc) {
                const profileMatch = (c.client_type === 'ASOCIACION') && (
                    (c.association_id !== null && String(c.association_id) === String(targetAssoc.id)) ||
                    (!c.association_id && c.association_name && c.association_name.trim().toLowerCase() === targetAssoc.name.trim().toLowerCase())
                );
                return profileMatch || custIdsWithMatchingOrders.has(String(c.id));
            }
            if (association_id && association_id !== 'all') {
                return (c.client_type === 'ASOCIACION' && String(c.association_id) === String(association_id)) || custIdsWithMatchingOrders.has(String(c.id));
            }
            if (client_type && client_type !== 'all') {
                return ((c.client_type || 'VENTA_DIRECTA') === client_type) || custIdsWithMatchingOrders.has(String(c.id));
            }
            return true;
        });

        // Adjuntar items y pagos a los pedidos
        let allPayments = [];
        if (orders.length > 0) {
            const orderIds = orders.map(o => o.id);
            const placeholders = orderIds.map(() => '?').join(',');

            const items = query(`
                SELECT oi.id, oi.order_id, oi.product_id, oi.quantity, oi.unit_price, oi.subtotal, oi.notes, p.name as product_name
                FROM order_items oi
                JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id IN (${placeholders})
            `, orderIds);

            const itemsByOrder = {};
            for (const it of items) {
                if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
                itemsByOrder[it.order_id].push(it);
            }

            allPayments = query(`
                SELECT p.id, p.order_id, p.customer_id, p.amount, p.payment_method, p.reference, p.notes, p.payment_date, o.order_number, o.delivery_date
                FROM payments p
                JOIN orders o ON p.order_id = o.id
                WHERE p.order_id IN (${placeholders})
                ORDER BY p.payment_date DESC, p.id DESC
            `, orderIds);

            const paymentsByOrder = {};
            for (const pay of allPayments) {
                if (!paymentsByOrder[pay.order_id]) paymentsByOrder[pay.order_id] = [];
                paymentsByOrder[pay.order_id].push(pay);
            }

            for (const o of orders) {
                o.items = itemsByOrder[o.id] || [];
                o.payments = paymentsByOrder[o.id] || [];
            }
        }

        // Agrupar estadísticas por cliente
        let customerSummaries = customersList.map(c => {
            const cType = c.client_type || 'VENTA_DIRECTA';
            const linkedAssoc = c.association_id ? assocMap[String(c.association_id)] : null;
            const resolvedAssocName = linkedAssoc ? linkedAssoc.name : (c.association_name || '');
            const effectivePct = resolveClientCommissionPct(c, defaultAssocPct, assocMap);
            const cOrders = orders.filter(o => o.customer_id === c.id && o.status !== 'CANCELADO');
            const totalOrders = cOrders.length;
            const totalPurchases = Math.round(cOrders.reduce((s, o) => s + (o.total_amount || 0), 0) * 100) / 100;
            const totalPaid = Math.round(cOrders.reduce((s, o) => s + (o.total_paid || 0), 0) * 100) / 100;
            const pendingBalance = Math.round(cOrders.reduce((s, o) => s + Math.max(0, (o.total_amount || 0) - (o.total_paid || 0)), 0) * 100) / 100;
            const assocOrders = cOrders.filter(o => o.sale_type === 'ASOCIACION');
            const associationSales = Math.round(assocOrders.reduce((s, o) => s + (o.total_amount || 0), 0) * 100) / 100;
            const associationCommissionAmount = Math.round(cOrders.reduce((s, o) => s + (o.order_commission || 0), 0) * 100) / 100;
            const netBakeryAmount = Math.round((totalPurchases - associationCommissionAmount) * 100) / 100;

            const orderDates = [...new Set(cOrders.map(o => o.delivery_date).filter(Boolean))];
            const unpaidOrders = cOrders.filter(o => ((o.total_amount || 0) - (o.total_paid || 0)) > 0.01);
            const unpaidDates = unpaidOrders.map(o => ({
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
                phone: c.phone,
                email: c.email,
                address: c.address,
                notes: c.notes,
                client_type: cType,
                association_id: c.association_id || null,
                association_name: resolvedAssocName,
                association_commission_pct: c.association_commission_pct,
                effective_commission_pct: effectivePct,
                association_sales: associationSales,
                association_commission_amount: associationCommissionAmount,
                net_bakery_amount: netBakeryAmount,
                total_orders: totalOrders,
                total_purchases: totalPurchases,
                total_paid: totalPaid,
                pending_balance: pendingBalance,
                order_dates: orderDates,
                unpaid_orders_count: unpaidOrders.length,
                unpaid_dates: unpaidDates
            };
        });

        if (debt_filter === 'with_debt') {
            customerSummaries = customerSummaries.filter(c => c.pending_balance > 0.01);
        } else if (debt_filter === 'paid') {
            customerSummaries = customerSummaries.filter(c => c.total_orders > 0 && c.pending_balance <= 0.01);
        }

        // Ordenar: primero quienes deben más, luego quienes tienen más compras
        customerSummaries.sort((a, b) => {
            if (b.pending_balance !== a.pending_balance) return b.pending_balance - a.pending_balance;
            if (b.total_purchases !== a.total_purchases) return b.total_purchases - a.total_purchases;
            return a.name.localeCompare(b.name);
        });

        const assocClients = customerSummaries.filter(c => c.client_type === 'ASOCIACION' || (c.association_sales || 0) > 0);
        const summary = {
            total_customers: customerSummaries.length,
            customers_with_orders: customerSummaries.filter(c => c.total_orders > 0).length,
            customers_with_debt: customerSummaries.filter(c => c.pending_balance > 0.01).length,
            association_customers_count: assocClients.length,
            total_orders: customerSummaries.reduce((s, c) => s + c.total_orders, 0),
            total_purchases: Math.round(customerSummaries.reduce((s, c) => s + c.total_purchases, 0) * 100) / 100,
            total_paid: Math.round(customerSummaries.reduce((s, c) => s + c.total_paid, 0) * 100) / 100,
            pending_balance: Math.round(customerSummaries.reduce((s, c) => s + c.pending_balance, 0) * 100) / 100,
            total_association_sales: Math.round(customerSummaries.reduce((s, c) => s + (c.association_sales || 0), 0) * 100) / 100,
            total_association_commission: Math.round(customerSummaries.reduce((s, c) => s + c.association_commission_amount, 0) * 100) / 100,
            default_association_commission_pct: defaultAssocPct
        };

        const response = {
            summary,
            customers: customerSummaries
        };

        if (association_id && association_id !== 'all' && assocMap[String(association_id)]) {
            response.selected_association = assocMap[String(association_id)];
        }

        if (customer_id) {
            const selCust = customerSummaries[0] || null;
            response.selected_customer = selCust;
            response.orders = orders;
            response.payments = allPayments;
        }

        res.json(response);
    } catch (err) {
        console.error('Error generando reporte de estatus de clientes:', err);
        res.status(500).json({ error: 'Error al consultar el estatus de clientes' });
    }
});

// Detalle de cliente con historial de pedidos y pagos
router.get('/:id', (req, res) => {
    try {
        const { id } = req.params;
        const customer = get('SELECT * FROM customers WHERE id = ?', [id]);
        if (!customer) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        const orders = query(`
            SELECT 
                id,
                order_number,
                delivery_date,
                delivery_time,
                delivery_type,
                status,
                payment_status,
                total_amount,
                total_paid,
                (total_amount - total_paid) as balance,
                created_at
            FROM orders
            WHERE customer_id = ?
            ORDER BY created_at DESC
        `, [id]);

        const payments = query(`
            SELECT 
                p.id,
                p.order_id,
                p.amount,
                p.payment_method,
                p.reference,
                p.notes,
                p.payment_date,
                o.order_number
            FROM payments p
            JOIN orders o ON p.order_id = o.id
            WHERE p.customer_id = ?
            ORDER BY p.payment_date DESC
        `, [id]);

        const stats = {
            total_orders: orders.length,
            total_purchases: orders.filter(o => o.status !== 'CANCELADO').reduce((acc, o) => acc + o.total_amount, 0),
            total_paid: orders.filter(o => o.status !== 'CANCELADO').reduce((acc, o) => acc + o.total_paid, 0),
            pending_balance: orders.filter(o => o.status !== 'CANCELADO').reduce((acc, o) => acc + o.balance, 0)
        };

        res.json({
            ...customer,
            stats,
            orders,
            payments
        });
    } catch (err) {
        console.error('Error consultando cliente:', err);
        res.status(500).json({ error: 'Error al consultar cliente' });
    }
});

// Crear cliente
router.post('/', (req, res) => {
    try {
        const { name, phone, email, address, notes, client_type, association_id, association_name, association_commission_pct } = req.body;
        if (!name || !name.trim()) {
            return res.status(400).json({ error: 'El nombre del cliente es obligatorio' });
        }

        const cType = client_type === 'ASOCIACION' ? 'ASOCIACION' : 'VENTA_DIRECTA';
        const assocId = (cType === 'ASOCIACION' && association_id !== undefined && association_id !== '' && association_id !== null)
            ? Number(association_id)
            : null;
        let assocName = cType === 'ASOCIACION' && association_name ? association_name.trim() : '';
        if (assocId) {
            const linked = get('SELECT name FROM associations WHERE id = ?', [assocId]);
            if (linked) assocName = linked.name;
        }
        const assocPct = (cType === 'ASOCIACION' && association_commission_pct !== undefined && association_commission_pct !== '' && association_commission_pct !== null)
            ? parseFloat(association_commission_pct)
            : null;

        const result = run(`
            INSERT INTO customers (name, phone, email, address, notes, client_type, association_id, association_name, association_commission_pct)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            name.trim(),
            phone ? phone.trim() : '',
            email ? email.trim() : '',
            address ? address.trim() : '',
            notes ? notes.trim() : '',
            cType,
            isNaN(assocId) ? null : assocId,
            assocName,
            isNaN(assocPct) ? null : assocPct
        ]);

        const created = get('SELECT * FROM customers WHERE id = ?', [result.lastInsertRowid]);
        res.status(201).json(created);
    } catch (err) {
        console.error('Error creando cliente:', err);
        res.status(500).json({ error: 'Error al guardar cliente' });
    }
});

// Actualizar cliente
router.put('/:id', (req, res) => {
    try {
        const { id } = req.params;
        const { name, phone, email, address, notes, client_type, association_id, association_name, association_commission_pct } = req.body;

        const current = get('SELECT * FROM customers WHERE id = ?', [id]);
        if (!current) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        const cType = client_type !== undefined
            ? (client_type === 'ASOCIACION' ? 'ASOCIACION' : 'VENTA_DIRECTA')
            : (current.client_type || 'VENTA_DIRECTA');

        let assocId = current.association_id || null;
        if (cType !== 'ASOCIACION') {
            assocId = null;
        } else if (association_id !== undefined) {
            assocId = (association_id === '' || association_id === null) ? null : Number(association_id);
            if (isNaN(assocId)) assocId = null;
        }

        let assocName = cType === 'ASOCIACION'
            ? (association_name !== undefined ? association_name.trim() : (current.association_name || ''))
            : '';
        if (assocId) {
            const linked = get('SELECT name FROM associations WHERE id = ?', [assocId]);
            if (linked) assocName = linked.name;
        }

        let assocPct = current.association_commission_pct;
        if (cType !== 'ASOCIACION') {
            assocPct = null;
        } else if (association_commission_pct !== undefined) {
            if (association_commission_pct === '' || association_commission_pct === null) {
                assocPct = null;
            } else {
                const parsed = parseFloat(association_commission_pct);
                assocPct = isNaN(parsed) ? null : parsed;
            }
        }

        run(`
            UPDATE customers
            SET name = ?, phone = ?, email = ?, address = ?, notes = ?, client_type = ?, association_id = ?, association_name = ?, association_commission_pct = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [
            name ? name.trim() : current.name,
            phone !== undefined ? phone.trim() : current.phone,
            email !== undefined ? email.trim() : current.email,
            address !== undefined ? address.trim() : current.address,
            notes !== undefined ? notes.trim() : current.notes,
            cType,
            assocId,
            assocName,
            assocPct,
            id
        ]);

        const updated = get('SELECT * FROM customers WHERE id = ?', [id]);
        res.json(updated);
    } catch (err) {
        console.error('Error actualizando cliente:', err);
        res.status(500).json({ error: 'Error al actualizar cliente' });
    }
});


// Eliminar cliente (con soporte para borrado forzado de pedidos y pagos)
router.delete('/:id', (req, res) => {
    try {
        const { id } = req.params;
        const force = req.query.force === 'true';

        const customer = get('SELECT * FROM customers WHERE id = ?', [id]);
        if (!customer) {
            return res.status(404).json({ error: 'Cliente no encontrado' });
        }

        const hasOrders = get('SELECT COUNT(*) as count FROM orders WHERE customer_id = ?', [id]);
        if (hasOrders && hasOrders.count > 0 && !force) {
            return res.status(400).json({ 
                error: `El cliente '${customer.name}' tiene ${hasOrders.count} pedido(s) registrados. ¿Deseas forzar la eliminación de este cliente y todo su historial de pedidos y pagos?`,
                has_orders: true,
                orders_count: hasOrders.count
            });
        }

        transaction(() => {
            if (force && hasOrders && hasOrders.count > 0) {
                // Obtener pedidos del cliente
                const clientOrders = query('SELECT id FROM orders WHERE customer_id = ?', [id]);
                for (const o of clientOrders) {
                    run('DELETE FROM payments WHERE order_id = ?', [o.id]);
                    run('DELETE FROM order_items WHERE order_id = ?', [o.id]);
                }
                run('DELETE FROM payments WHERE customer_id = ?', [id]);
                run('DELETE FROM orders WHERE customer_id = ?', [id]);
            }

            run('DELETE FROM customers WHERE id = ?', [id]);
        });

        res.json({ message: `Cliente '${customer.name}' eliminado con éxito` });
    } catch (err) {
        console.error('Error eliminando cliente:', err);
        res.status(500).json({ error: 'Error al eliminar cliente' });
    }
});

module.exports = router;
