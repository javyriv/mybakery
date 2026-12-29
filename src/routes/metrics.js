const express = require('express');
const router = express.Router();
const { query, get } = require('../database/db');
const { getLocalToday, getLocalDayOffset, getLocalMonthRange } = require('../utils/dateHelper');

// Obtener métricas financieras y operativas con filtro de período o fechas personalizadas
router.get('/', (req, res) => {
    try {
        const { period, start_date, end_date, date } = req.query; // 'today', 'week', 'month', 'all', o rango personalizado

        let dateFilterOrders = "WHERE o.status != 'CANCELADO'";
        let dateFilterPayments = "WHERE 1=1";
        const today = getLocalToday();
        const weekAgo = getLocalDayOffset(-7);
        const curMonth = getLocalMonthRange(0);

        if (date) {
            dateFilterOrders += ` AND o.delivery_date = '${date}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') = '${date}'`;
        } else if (start_date && end_date) {
            dateFilterOrders += ` AND o.delivery_date BETWEEN '${start_date}' AND '${end_date}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') BETWEEN '${start_date}' AND '${end_date}'`;
        } else if (start_date) {
            dateFilterOrders += ` AND o.delivery_date >= '${start_date}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') >= '${start_date}'`;
        } else if (end_date) {
            dateFilterOrders += ` AND o.delivery_date <= '${end_date}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') <= '${end_date}'`;
        } else if (period === 'today') {
            dateFilterOrders += ` AND o.delivery_date = '${today}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') = '${today}'`;
        } else if (period === 'week') {
            dateFilterOrders += ` AND o.delivery_date >= '${weekAgo}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') >= '${weekAgo}'`;
        } else if (period === 'month') {
            dateFilterOrders += ` AND o.delivery_date >= '${curMonth.start}'`;
            dateFilterPayments += ` AND date(p.payment_date, 'localtime') >= '${curMonth.start}'`;
        }

        // Totales de pedidos (Ventas pactadas y costos de insumos)
        const totals = get(`
            SELECT 
                COUNT(*) as total_orders,
                COALESCE(SUM(total_amount), 0) as total_revenue,
                COALESCE(SUM(total_cost), 0) as total_cost,
                COALESCE(SUM(total_paid), 0) as total_collected,
                COALESCE(SUM(total_amount - total_paid), 0) as total_receivables
            FROM orders o
            ${dateFilterOrders}
        `);

        // Ganancia neta y margen
        const netProfit = totals.total_revenue - totals.total_cost;
        const profitMarginPct = totals.total_revenue > 0 
            ? Math.round(((netProfit / totals.total_revenue) * 100) * 10) / 10 
            : 0;

        // Cuentas por cobrar globales (todos los pedidos pendientes de pago no cancelados)
        const globalReceivables = get(`
            SELECT COALESCE(SUM(total_amount - total_paid), 0) as pending_balance
            FROM orders
            WHERE status != 'CANCELADO' AND payment_status != 'PAGADO'
        `);

        // Desglose de pedidos por estado
        const statusBreakdown = query(`
            SELECT status, COUNT(*) as count, COALESCE(SUM(total_amount), 0) as total_amount
            FROM orders
            GROUP BY status
        `);

        // Top 5 Productos más vendidos en el período
        const topProducts = query(`
            SELECT 
                p.id,
                p.name,
                p.category,
                SUM(oi.quantity) as units_sold,
                SUM(oi.subtotal) as total_revenue,
                SUM(oi.unit_cost * oi.quantity) as total_cost,
                SUM(oi.subtotal - (oi.unit_cost * oi.quantity)) as profit
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            JOIN products p ON oi.product_id = p.id
            WHERE o.status != 'CANCELADO'
            ${dateFilterOrders ? dateFilterOrders.replace('WHERE', 'AND') : ''}
            GROUP BY p.id
            ORDER BY units_sold DESC
            LIMIT 5
        `);

        // Datos para gráfico (si es rango personalizado, fecha específica o histórico agrupa por fechas de pedidos)
        let dailyChart;
        if (date) {
            dailyChart = query(`
                SELECT 
                    o.delivery_date as date,
                    COALESCE(SUM(o.total_amount), 0) as revenue,
                    COALESCE(SUM(o.total_cost), 0) as cost,
                    COALESCE(SUM(o.total_amount - o.total_cost), 0) as profit
                FROM orders o
                WHERE o.status != 'CANCELADO' AND o.delivery_date = '${date}'
                GROUP BY o.delivery_date
            `);
            if (dailyChart.length === 0) {
                dailyChart = [{ date, revenue: 0, cost: 0, profit: 0 }];
            }
        } else if (start_date || end_date || period === 'all') {
            dailyChart = query(`
                SELECT 
                    o.delivery_date as date,
                    COALESCE(SUM(o.total_amount), 0) as revenue,
                    COALESCE(SUM(o.total_cost), 0) as cost,
                    COALESCE(SUM(o.total_amount - o.total_cost), 0) as profit
                FROM orders o
                ${dateFilterOrders}
                GROUP BY o.delivery_date
                ORDER BY o.delivery_date ASC
            `);
        } else {
            dailyChart = query(`
                WITH RECURSIVE dates(date) AS (
                    SELECT '${getLocalDayOffset(-6)}'
                    UNION ALL
                    SELECT date(date, '+1 day')
                    FROM dates
                    WHERE date < '${today}'
                )
                SELECT 
                    d.date,
                    COALESCE(SUM(o.total_amount), 0) as revenue,
                    COALESCE(SUM(o.total_cost), 0) as cost,
                    COALESCE(SUM(o.total_amount - o.total_cost), 0) as profit
                FROM dates d
                LEFT JOIN orders o ON d.date = o.delivery_date AND o.status != 'CANCELADO'
                GROUP BY d.date
                ORDER BY d.date ASC
            `);
        }

        // Resumen de consumo de insumos e ingredientes usados en el período
        const ingredientsConsumed = query(`
            SELECT 
                i.id as ingredient_id,
                i.name as ingredient_name,
                i.category as ingredient_category,
                i.unit as ingredient_unit,
                i.cost_per_unit,
                ROUND(SUM((r.quantity * (oi.quantity / COALESCE(NULLIF(p.yield_quantity, 0), 1)))), 3) as total_used,
                ROUND(SUM((r.quantity * (oi.quantity / COALESCE(NULLIF(p.yield_quantity, 0), 1))) * i.cost_per_unit), 2) as total_cost,
                COUNT(DISTINCT o.id) as orders_count
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            JOIN products p ON oi.product_id = p.id
            JOIN recipes r ON r.product_id = p.id
            JOIN ingredients i ON r.ingredient_id = i.id
            WHERE o.status != 'CANCELADO'
            ${dateFilterOrders ? dateFilterOrders.replace('WHERE', 'AND') : ''}
            GROUP BY i.id
            ORDER BY total_cost DESC, total_used DESC
        `);

        // Desglose de insumos consumidos por receta / producto vendido
        const productsSold = query(`
            SELECT 
                p.id as product_id,
                p.name as product_name,
                p.category as product_category,
                COALESCE(p.yield_quantity, 1) as yield_quantity,
                COALESCE(p.yield_unit, 'unidad') as yield_unit,
                SUM(oi.quantity) as total_units_sold,
                SUM(oi.subtotal) as total_revenue,
                SUM(oi.unit_cost * oi.quantity) as total_cost,
                COUNT(DISTINCT o.id) as orders_count
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            JOIN products p ON oi.product_id = p.id
            WHERE o.status != 'CANCELADO'
            ${dateFilterOrders ? dateFilterOrders.replace('WHERE', 'AND') : ''}
            GROUP BY p.id
            ORDER BY total_units_sold DESC, total_revenue DESC
        `);

        const recipesConsumed = productsSold.map(p => {
            const yieldQty = p.yield_quantity > 0 ? p.yield_quantity : 1;
            const scale = p.total_units_sold / yieldQty;
            const ingredients = query(`
                SELECT 
                    r.ingredient_id,
                    i.name as ingredient_name,
                    i.category as ingredient_category,
                    i.unit as ingredient_unit,
                    i.cost_per_unit,
                    r.quantity as base_quantity,
                    ROUND(r.quantity * ?, 3) as total_used,
                    ROUND(r.quantity * ? * i.cost_per_unit, 2) as total_cost
                FROM recipes r
                JOIN ingredients i ON r.ingredient_id = i.id
                WHERE r.product_id = ?
                ORDER BY i.name ASC
            `, [scale, scale, p.product_id]);

            const totalIngredientsCost = ingredients.reduce((sum, ing) => sum + (ing.total_cost || 0), 0);
            return {
                ...p,
                total_ingredients_cost: Math.round(totalIngredientsCost * 100) / 100,
                ingredients
            };
        });

        // Resumen rápido de inventario
        const inventorySummary = get(`
            SELECT 
                COUNT(*) as total_ingredients,
                SUM(CASE WHEN current_stock <= min_stock THEN 1 ELSE 0 END) as low_stock_count,
                COALESCE(SUM(current_stock * cost_per_unit), 0) as total_inventory_value
            FROM ingredients
        `);

        // Resumen detallado del estado de pedidos por producto (Entregados vs. Pendientes)
        const productsOrderStatusRaw = query(`
            SELECT 
                p.id,
                p.name,
                p.category,
                COALESCE(p.yield_unit, 'unidad') as yield_unit,
                COUNT(DISTINCT o.id) as orders_count,
                COALESCE(SUM(oi.quantity), 0) as total_units,
                COALESCE(SUM(CASE WHEN o.status = 'ENTREGADO' THEN oi.quantity ELSE 0 END), 0) as delivered_units,
                COALESCE(SUM(CASE WHEN o.status IN ('PENDIENTE', 'EN_PREPARACION', 'LISTO') THEN oi.quantity ELSE 0 END), 0) as pending_units,
                COALESCE(SUM(CASE WHEN o.status = 'PENDIENTE' THEN oi.quantity ELSE 0 END), 0) as status_pending,
                COALESCE(SUM(CASE WHEN o.status = 'EN_PREPARACION' THEN oi.quantity ELSE 0 END), 0) as status_baking,
                COALESCE(SUM(CASE WHEN o.status = 'LISTO' THEN oi.quantity ELSE 0 END), 0) as status_ready,
                COALESCE(SUM(oi.subtotal), 0) as total_revenue,
                COALESCE(SUM(CASE WHEN o.status = 'ENTREGADO' THEN oi.subtotal ELSE 0 END), 0) as delivered_revenue,
                COALESCE(SUM(CASE WHEN o.status IN ('PENDIENTE', 'EN_PREPARACION', 'LISTO') THEN oi.subtotal ELSE 0 END), 0) as pending_revenue
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            JOIN products p ON oi.product_id = p.id
            ${dateFilterOrders}
            GROUP BY p.id
            ORDER BY pending_units DESC, total_units DESC
        `);

        // Detalle de pedidos por producto (para ver clientes, fechas y estatus al hacer clic)
        const productOrderDetails = query(`
            SELECT
                oi.product_id,
                o.id as order_id,
                o.order_number,
                o.customer_id,
                COALESCE(c.name, '—') as customer_name,
                COALESCE(c.phone, '') as customer_phone,
                o.delivery_date,
                COALESCE(o.delivery_time, '') as delivery_time,
                COALESCE(o.delivery_type, 'RETIRO') as delivery_type,
                o.status,
                o.payment_status,
                COALESCE(o.total_amount, 0) as order_total,
                COALESCE(o.total_paid, 0) as order_paid,
                COALESCE(o.notes, '') as notes,
                SUM(oi.quantity) as quantity,
                SUM(oi.subtotal) as subtotal
            FROM order_items oi
            JOIN orders o ON oi.order_id = o.id
            LEFT JOIN customers c ON o.customer_id = c.id
            ${dateFilterOrders}
            GROUP BY oi.product_id, o.id
            ORDER BY
                CASE o.status
                    WHEN 'PENDIENTE' THEN 1
                    WHEN 'EN_PREPARACION' THEN 2
                    WHEN 'LISTO' THEN 3
                    WHEN 'ENTREGADO' THEN 4
                    ELSE 5
                END ASC,
                o.delivery_date ASC,
                o.id DESC
        `);

        const detailsByProduct = {};
        for (const row of productOrderDetails) {
            if (!detailsByProduct[row.product_id]) detailsByProduct[row.product_id] = [];
            detailsByProduct[row.product_id].push({
                ...row,
                order_balance: Math.max(0, Math.round(((row.order_total || 0) - (row.order_paid || 0)) * 100) / 100)
            });
        }

        const productsOrderStatus = productsOrderStatusRaw.map(p => ({
            ...p,
            orders: detailsByProduct[p.id] || []
        }));

        res.json({
            period: period || (start_date && end_date ? `${start_date} al ${end_date}` : (date || 'custom')),
            filters: { period, start_date, end_date, date },
            summary: {
                total_orders: totals.total_orders,
                total_revenue: totals.total_revenue,
                total_cost: totals.total_cost,
                net_profit: netProfit,
                profit_margin_pct: profitMarginPct,
                total_collected: totals.total_collected,
                period_receivables: totals.total_receivables,
                global_receivables: globalReceivables.pending_balance
            },
            inventory: inventorySummary,
            status_breakdown: statusBreakdown,
            top_products: topProducts,
            products_order_status: productsOrderStatus,
            ingredients_consumed: ingredientsConsumed,
            recipes_consumed: recipesConsumed,
            daily_chart: dailyChart
        });
    } catch (err) {
        console.error('Error calculando métricas:', err);
        res.status(500).json({ error: 'Error al generar reporte financiero' });
    }
});

module.exports = router;
