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

function getNextInvoiceMeta() {
    const prefixRow = get("SELECT value FROM settings WHERE key = 'invoice_prefix'");
    const nextRow = get("SELECT value FROM settings WHERE key = 'invoice_next_consecutive'");
    const maxRow = get("SELECT COALESCE(MAX(consecutive_num), 0) as max_num FROM invoices");

    const prefix = (prefixRow && prefixRow.value && prefixRow.value.trim()) ? prefixRow.value.trim().toUpperCase() : 'FAC';
    const configuredNext = nextRow ? (parseInt(nextRow.value, 10) || 1) : 1;
    const dbNext = (maxRow ? (parseInt(maxRow.max_num, 10) || 0) : 0) + 1;
    const nextConsecutive = Math.max(configuredNext, dbNext);
    const year = new Date().getFullYear();
    const previewNumber = `${prefix}-${year}-${String(nextConsecutive).padStart(4, '0')}`;

    return { prefix, next_consecutive: nextConsecutive, preview_number: previewNumber };
}

function hydrateInvoice(row) {
    if (!row) return null;
    let order_ids = [];
    let items = [];
    try { order_ids = JSON.parse(row.order_ids_json || '[]'); } catch (e) { order_ids = []; }
    try { items = JSON.parse(row.items_json || '[]'); } catch (e) { items = []; }
    return {
        ...row,
        deduct_commission: Boolean(row.deduct_commission),
        order_ids,
        items
    };
}

function getInvoicedOrderMap() {
    const activeInvoices = query("SELECT id, invoice_number, order_ids_json FROM invoices WHERE payment_status != 'ANULADA'");
    const map = {};
    for (const inv of activeInvoices) {
        let ids = [];
        try { ids = JSON.parse(inv.order_ids_json || '[]'); } catch (e) { ids = []; }
        for (const oid of ids) {
            map[String(oid)] = { invoice_id: inv.id, invoice_number: inv.invoice_number };
        }
    }
    return map;
}

// Obtener siguiente consecutivo disponible
router.get('/next-number', (req, res) => {
    try {
        res.json(getNextInvoiceMeta());
    } catch (err) {
        console.error('Error obteniendo consecutivo de factura:', err);
        res.status(500).json({ error: 'Error al consultar consecutivo' });
    }
});

// Obtener pedidos disponibles para facturar por cliente o por asociación
router.get('/pending-orders', (req, res) => {
    try {
        const { recipient_type, customer_id, association_id, start_date, end_date, include_invoiced } = req.query;
        const invoicedMap = getInvoicedOrderMap();
        const assocMap = buildAssociationMap(query('SELECT * FROM associations'));
        const defaultPct = getDefaultAssociationCommissionPct(get);

        let targetAssoc = null;
        let recipient = null;

        if (recipient_type === 'ASOCIACION') {
            if (!association_id) return res.json({ recipient: null, orders: [] });
            const assoc = get('SELECT * FROM associations WHERE id = ?', [association_id]);
            if (!assoc) return res.status(404).json({ error: 'Asociación no encontrada' });
            targetAssoc = assoc;
            recipient = {
                type: 'ASOCIACION',
                id: assoc.id,
                name: assoc.name,
                contact_name: assoc.contact_name || '',
                phone: assoc.phone || '',
                email: assoc.email || '',
                address: '',
                commission_pct: parseFloat(assoc.commission_pct) || 0
            };
        } else {
            if (!customer_id) return res.json({ recipient: null, orders: [] });
            const cust = get('SELECT * FROM customers WHERE id = ?', [customer_id]);
            if (!cust) return res.status(404).json({ error: 'Cliente no encontrado' });
            recipient = {
                type: 'CLIENTE',
                id: cust.id,
                name: cust.name,
                phone: cust.phone || '',
                email: cust.email || '',
                address: cust.address || '',
                client_type: cust.client_type || 'VENTA_DIRECTA',
                association_id: cust.association_id || null,
                association_name: cust.association_name || '',
                commission_pct: 0
            };
        }

        let sql = `
            SELECT
                o.*,
                ROUND(o.total_amount - o.total_paid, 2) as pending_balance,
                c.name as customer_name,
                c.phone as customer_phone,
                COALESCE(c.client_type, 'VENTA_DIRECTA') as customer_client_type,
                c.association_id as customer_association_id,
                COALESCE(c.association_name, '') as customer_association_name,
                c.association_commission_pct as customer_association_commission_pct
            FROM orders o
            JOIN customers c ON o.customer_id = c.id
            WHERE o.status != 'CANCELADO'
        `;
        const params = [];

        if (recipient_type !== 'ASOCIACION') {
            sql += ' AND o.customer_id = ?';
            params.push(customer_id);
        }

        if (start_date && end_date) {
            sql += ' AND o.delivery_date BETWEEN ? AND ?';
            params.push(start_date, end_date);
        } else if (start_date) {
            sql += ' AND o.delivery_date >= ?';
            params.push(start_date);
        } else if (end_date) {
            sql += ' AND o.delivery_date <= ?';
            params.push(end_date);
        }

        sql += ' ORDER BY o.delivery_date DESC, o.id DESC';
        let orders = query(sql, params).map(o => {
            const meta = resolveOrderSaleMeta(o, {
                client_type: o.customer_client_type,
                association_id: o.customer_association_id,
                association_name: o.customer_association_name,
                association_commission_pct: o.customer_association_commission_pct
            }, assocMap, defaultPct);
            return {
                ...o,
                sale_type: meta.sale_type,
                association_id: meta.association_id,
                association_name: meta.association_name,
                effective_commission_pct: meta.effective_commission_pct
            };
        });

        let excludedAssociationOrdersCount = 0;
        const excludedAssocSummaryMap = {};

        if (targetAssoc) {
            orders = orders.filter(o => orderMatchesAssociation(o, targetAssoc));
        } else {
            // Para facturación directa al CLIENTE: deshabilitar/excluir todos los pedidos marcados como ASOCIACION
            const assocOrdersForClient = orders.filter(o => o.sale_type === 'ASOCIACION');
            excludedAssociationOrdersCount = assocOrdersForClient.length;
            for (const ao of assocOrdersForClient) {
                const key = String(ao.association_id || ao.association_name || 'ASOCIACION');
                if (!excludedAssocSummaryMap[key]) {
                    excludedAssocSummaryMap[key] = {
                        id: ao.association_id || null,
                        name: ao.association_name || 'Asociación',
                        count: 0
                    };
                }
                excludedAssocSummaryMap[key].count++;
            }
            orders = orders.filter(o => o.sale_type !== 'ASOCIACION');
        }

        if (orders.length > 0) {
            const orderIds = orders.map(o => o.id);
            const oPlaceholders = orderIds.map(() => '?').join(',');
            const allItems = query(`
                SELECT oi.id, oi.order_id, oi.product_id, oi.quantity, oi.unit_price, oi.subtotal, oi.notes, p.name as product_name
                FROM order_items oi
                JOIN products p ON oi.product_id = p.id
                WHERE oi.order_id IN (${oPlaceholders})
            `, orderIds);
            const itemsByOrder = {};
            for (const it of allItems) {
                if (!itemsByOrder[it.order_id]) itemsByOrder[it.order_id] = [];
                itemsByOrder[it.order_id].push(it);
            }
            orders = orders.map(o => {
                const invInfo = invoicedMap[String(o.id)] || null;
                return {
                    ...o,
                    items: itemsByOrder[o.id] || [],
                    already_invoiced: Boolean(invInfo),
                    invoice_id: invInfo ? invInfo.invoice_id : null,
                    invoice_number: invInfo ? invInfo.invoice_number : null
                };
            });
        }

        if (include_invoiced !== 'true') {
            orders = orders.filter(o => !o.already_invoiced);
        }

        res.json({
            recipient,
            orders,
            excluded_association_orders_count: excludedAssociationOrdersCount,
            excluded_associations: Object.values(excludedAssocSummaryMap)
        });
    } catch (err) {
        console.error('Error consultando pedidos para facturar:', err);
        res.status(500).json({ error: 'Error al consultar pedidos para facturación' });
    }
});

// Listar facturas emitidas con filtros y resumen KPI
router.get('/', (req, res) => {
    try {
        const { recipient_type, payment_status, customer_id, association_id, period, start_date, end_date, search } = req.query;
        const today = getLocalToday();

        let sql = 'SELECT * FROM invoices WHERE 1=1';
        const params = [];

        if (recipient_type && recipient_type !== 'all') {
            sql += ' AND recipient_type = ?';
            params.push(recipient_type);
        }
        if (payment_status && payment_status !== 'all') {
            sql += ' AND payment_status = ?';
            params.push(payment_status);
        }
        if (customer_id) {
            sql += ' AND customer_id = ?';
            params.push(customer_id);
        }
        if (association_id) {
            sql += ' AND association_id = ?';
            params.push(association_id);
        }

        if (start_date && end_date) {
            sql += ' AND issue_date BETWEEN ? AND ?';
            params.push(start_date, end_date);
        } else if (start_date) {
            sql += ' AND issue_date >= ?';
            params.push(start_date);
        } else if (end_date) {
            sql += ' AND issue_date <= ?';
            params.push(end_date);
        } else if (period === 'today') {
            sql += ' AND issue_date = ?';
            params.push(today);
        } else if (period === 'week') {
            const weekAgo = getLocalDayOffset(-7);
            sql += ' AND issue_date >= ?';
            params.push(weekAgo);
        } else if (period === 'month') {
            const now = new Date();
            const y = now.getFullYear(), m = now.getMonth() + 1;
            const firstDay = `${y}-${String(m).padStart(2, '0')}-01`;
            const lastDay = `${y}-${String(m).padStart(2, '0')}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
            sql += ' AND issue_date BETWEEN ? AND ?';
            params.push(firstDay, lastDay);
        }

        sql += ' ORDER BY consecutive_num DESC, id DESC';
        let rows = query(sql, params).map(hydrateInvoice);

        if (search && search.trim()) {
            const q = search.trim().toLowerCase();
            rows = rows.filter(inv =>
                (inv.invoice_number || '').toLowerCase().includes(q) ||
                (inv.recipient_name || '').toLowerCase().includes(q) ||
                (inv.recipient_email || '').toLowerCase().includes(q) ||
                (inv.recipient_phone || '').toLowerCase().includes(q)
            );
        }

        const active = rows.filter(r => r.payment_status !== 'ANULADA');
        const nextMeta = getNextInvoiceMeta();
        const summary = {
            total_invoices: rows.length,
            active_invoices: active.length,
            paid_invoices: active.filter(r => r.payment_status === 'PAGADA').length,
            pending_invoices: active.filter(r => r.payment_status !== 'PAGADA').length,
            total_billed: Math.round(active.reduce((s, r) => s + (r.total_amount || 0), 0) * 100) / 100,
            total_paid: Math.round(active.reduce((s, r) => s + (r.total_paid || 0), 0) * 100) / 100,
            total_balance_due: Math.round(active.reduce((s, r) => s + Math.max(0, r.balance_due || 0), 0) * 100) / 100,
            next_invoice_number: nextMeta.preview_number,
            next_consecutive: nextMeta.next_consecutive,
            invoice_prefix: nextMeta.prefix
        };

        res.json({ summary, invoices: rows });
    } catch (err) {
        console.error('Error listando facturas:', err);
        res.status(500).json({ error: 'Error al consultar facturas' });
    }
});

// Obtener detalle de una factura
router.get('/:id', (req, res) => {
    try {
        const row = get('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
        if (!row) return res.status(404).json({ error: 'Factura no encontrada' });
        res.json(hydrateInvoice(row));
    } catch (err) {
        console.error('Error consultando factura:', err);
        res.status(500).json({ error: 'Error al consultar factura' });
    }
});

// Crear nueva factura con consecutivo automático
router.post('/', (req, res) => {
    try {
        const {
            recipient_type,
            customer_id,
            association_id,
            recipient_name,
            recipient_tax_id,
            recipient_phone,
            recipient_email,
            recipient_address,
            issue_date,
            due_date,
            sale_condition,
            payment_method,
            discount_amount,
            commission_pct,
            deduct_commission,
            tax_pct,
            total_paid,
            order_ids,
            items,
            notes
        } = req.body;

        if (!recipient_name || !recipient_name.trim()) {
            return res.status(400).json({ error: 'El nombre del cliente o asociación es obligatorio' });
        }
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: 'Debe seleccionar al menos un pedido o detalle para facturar' });
        }

        const rType = recipient_type === 'ASOCIACION' ? 'ASOCIACION' : 'CLIENTE';

        // Candado de negocio: no permitir facturación directa al cliente para pedidos que son por Asociación
        const safeOrderIds = Array.isArray(order_ids) ? order_ids : [];
        if (rType === 'CLIENTE' && safeOrderIds.length > 0) {
            const placeholders = safeOrderIds.map(() => '?').join(',');
            const linkedOrders = query(`
                SELECT o.*, c.client_type as customer_client_type, c.association_id as customer_association_id,
                       c.association_name as customer_association_name, c.association_commission_pct as customer_association_commission_pct
                FROM orders o
                JOIN customers c ON o.customer_id = c.id
                WHERE o.id IN (${placeholders})
            `, safeOrderIds);
            const assocMap = buildAssociationMap(query('SELECT * FROM associations'));
            const defaultPct = getDefaultAssociationCommissionPct(get);
            const forbidden = linkedOrders.filter(o => {
                const meta = resolveOrderSaleMeta(o, {
                    client_type: o.customer_client_type,
                    association_id: o.customer_association_id,
                    association_name: o.customer_association_name,
                    association_commission_pct: o.customer_association_commission_pct
                }, assocMap, defaultPct);
                return meta.sale_type === 'ASOCIACION';
            });
            if (forbidden.length > 0) {
                const nums = forbidden.map(o => `#${o.order_number}`).join(', ');
                return res.status(400).json({
                    error: `No se permite facturar directamente al cliente pedidos de asociación (${nums}). Debe emitir la factura general a la asociación correspondiente.`
                });
            }
        }
        const subtotal = Math.round(items.reduce((s, it) => s + (parseFloat(it.subtotal) || 0), 0) * 100) / 100;
        const discount = Math.max(0, Math.round((parseFloat(discount_amount) || 0) * 100) / 100);
        const commPct = rType === 'ASOCIACION' ? Math.max(0, parseFloat(commission_pct) || 0) : 0;
        const commAmt = rType === 'ASOCIACION' ? Math.round(subtotal * (commPct / 100) * 100) / 100 : 0;
        const deductComm = rType === 'ASOCIACION' && Boolean(deduct_commission) ? 1 : 0;

        const taxableBase = Math.max(0, subtotal - discount - (deductComm ? commAmt : 0));
        const tPct = Math.max(0, parseFloat(tax_pct) || 0);
        const tAmt = Math.round(taxableBase * (tPct / 100) * 100) / 100;
        const totalAmount = Math.round((taxableBase + tAmt) * 100) / 100;
        const paidAmt = Math.max(0, Math.round((parseFloat(total_paid) || 0) * 100) / 100);
        const balanceDue = Math.max(0, Math.round((totalAmount - paidAmt) * 100) / 100);

        let payStatus = 'PENDIENTE';
        if (balanceDue <= 0.01 && totalAmount > 0) payStatus = 'PAGADA';
        else if (paidAmt > 0) payStatus = 'ABONO_PARCIAL';

        let createdId;
        transaction(() => {
            const meta = getNextInvoiceMeta();
            const issueDt = issue_date || getLocalToday();

            const result = run(`
                INSERT INTO invoices (
                    invoice_number, consecutive_num, recipient_type, customer_id, association_id,
                    recipient_name, recipient_tax_id, recipient_phone, recipient_email, recipient_address,
                    issue_date, due_date, sale_condition, payment_method, payment_status,
                    subtotal, discount_amount, commission_pct, commission_amount, deduct_commission,
                    tax_pct, tax_amount, total_amount, total_paid, balance_due,
                    order_ids_json, items_json, notes
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `, [
                meta.preview_number,
                meta.next_consecutive,
                rType,
                customer_id ? Number(customer_id) : null,
                association_id ? Number(association_id) : null,
                recipient_name.trim(),
                (recipient_tax_id || '').trim(),
                (recipient_phone || '').trim(),
                (recipient_email || '').trim(),
                (recipient_address || '').trim(),
                issueDt,
                (due_date || '').trim(),
                sale_condition || 'CONTADO',
                payment_method || 'SINPE_TRANSFERENCIA',
                payStatus,
                subtotal,
                discount,
                commPct,
                commAmt,
                deductComm,
                tPct,
                tAmt,
                totalAmount,
                paidAmt,
                balanceDue,
                JSON.stringify(Array.isArray(order_ids) ? order_ids : []),
                JSON.stringify(items),
                (notes || '').trim()
            ]);

            createdId = result.lastInsertRowid;
            run("INSERT OR REPLACE INTO settings (key, value) VALUES ('invoice_next_consecutive', ?)", [String(meta.next_consecutive + 1)]);
        });

        const created = hydrateInvoice(get('SELECT * FROM invoices WHERE id = ?', [createdId]));
        res.status(201).json(created);
    } catch (err) {
        console.error('Error creando factura:', err);
        res.status(500).json({ error: 'Error al generar factura: ' + err.message });
    }
});

// Actualizar estado de pago / anulación de factura
router.patch('/:id/status', (req, res) => {
    try {
        const { id } = req.params;
        const { payment_status, total_paid, payment_method } = req.body;
        const valid = ['PENDIENTE', 'ABONO_PARCIAL', 'PAGADA', 'ANULADA'];
        if (!valid.includes(payment_status)) {
            return res.status(400).json({ error: 'Estado de factura no válido' });
        }

        const current = get('SELECT * FROM invoices WHERE id = ?', [id]);
        if (!current) return res.status(404).json({ error: 'Factura no encontrada' });

        let newPaid = current.total_paid;
        let newBalance = current.balance_due;
        if (payment_status === 'PAGADA') {
            newPaid = current.total_amount;
            newBalance = 0;
        } else if (payment_status === 'ANULADA') {
            newBalance = 0;
        } else if (total_paid !== undefined) {
            newPaid = Math.max(0, Math.round((parseFloat(total_paid) || 0) * 100) / 100);
            newBalance = Math.max(0, Math.round((current.total_amount - newPaid) * 100) / 100);
        }

        run(`
            UPDATE invoices
            SET payment_status = ?, total_paid = ?, balance_due = ?, payment_method = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [
            payment_status,
            newPaid,
            newBalance,
            payment_method || current.payment_method,
            id
        ]);

        const updated = hydrateInvoice(get('SELECT * FROM invoices WHERE id = ?', [id]));
        res.json({ message: `Factura #${updated.invoice_number} marcada como ${payment_status}`, invoice: updated });
    } catch (err) {
        console.error('Error actualizando estado de factura:', err);
        res.status(500).json({ error: 'Error al actualizar estado de factura' });
    }
});

// Eliminar factura
router.delete('/:id', (req, res) => {
    try {
        const current = get('SELECT * FROM invoices WHERE id = ?', [req.params.id]);
        if (!current) return res.status(404).json({ error: 'Factura no encontrada' });
        run('DELETE FROM invoices WHERE id = ?', [req.params.id]);
        res.json({ message: `Factura #${current.invoice_number} eliminada con éxito` });
    } catch (err) {
        console.error('Error eliminando factura:', err);
        res.status(500).json({ error: 'Error al eliminar factura' });
    }
});

module.exports = router;
