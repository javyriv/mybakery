// Helper compartido para resolver el tipo de venta (Venta Directa vs Asociación) por pedido,
// manteniendo compatibilidad total con pedidos antiguos que heredan la configuración del cliente.

function getDefaultAssociationCommissionPct(getFn) {
    try {
        const row = getFn("SELECT value FROM settings WHERE key = 'association_commission_pct'");
        if (row && row.value !== undefined && row.value !== '') {
            const parsed = parseFloat(row.value);
            if (!isNaN(parsed) && parsed >= 0) return parsed;
        }
    } catch (e) {}
    return 10;
}

function buildAssociationMap(assocRows) {
    const map = {};
    for (const a of (assocRows || [])) {
        map[String(a.id)] = a;
    }
    return map;
}

function findAssociationByIdOrName(assocId, assocName, assocMap) {
    if (assocId !== null && assocId !== undefined && assocId !== '' && assocMap[String(assocId)]) {
        return assocMap[String(assocId)];
    }
    if (assocName && String(assocName).trim()) {
        const target = String(assocName).trim().toLowerCase();
        for (const a of Object.values(assocMap)) {
            if ((a.name || '').trim().toLowerCase() === target) return a;
        }
    }
    return null;
}

function resolveOrderSaleMeta(order, customer, assocMap = {}, defaultPct = 10) {
    const explicitType = (order && order.sale_type && String(order.sale_type).trim())
        ? String(order.sale_type).trim().toUpperCase()
        : null;

    if (explicitType === 'VENTA_DIRECTA') {
        return {
            sale_type: 'VENTA_DIRECTA',
            association_id: null,
            association_name: '',
            effective_commission_pct: 0
        };
    }

    if (explicitType === 'ASOCIACION') {
        const linked = findAssociationByIdOrName(order.association_id, order.association_name, assocMap);
        let pct = defaultPct;
        if (order.association_commission_pct !== null && order.association_commission_pct !== undefined && order.association_commission_pct !== '') {
            const p = parseFloat(order.association_commission_pct);
            if (!isNaN(p) && p >= 0) pct = p;
        } else if (linked) {
            const p = parseFloat(linked.commission_pct);
            if (!isNaN(p) && p >= 0) pct = p;
        }
        return {
            sale_type: 'ASOCIACION',
            association_id: linked ? linked.id : (order.association_id || null),
            association_name: linked ? linked.name : (order.association_name || ''),
            effective_commission_pct: pct
        };
    }

    // Pedido heredado sin sale_type explícito: usar la configuración del cliente
    const cType = (customer && customer.client_type === 'ASOCIACION') ? 'ASOCIACION' : 'VENTA_DIRECTA';
    if (cType !== 'ASOCIACION') {
        return {
            sale_type: 'VENTA_DIRECTA',
            association_id: null,
            association_name: '',
            effective_commission_pct: 0
        };
    }

    const linked = findAssociationByIdOrName(customer.association_id, customer.association_name, assocMap);
    let pct = defaultPct;
    if (customer.association_commission_pct !== null && customer.association_commission_pct !== undefined && customer.association_commission_pct !== '') {
        const p = parseFloat(customer.association_commission_pct);
        if (!isNaN(p) && p >= 0) pct = p;
    } else if (linked) {
        const p = parseFloat(linked.commission_pct);
        if (!isNaN(p) && p >= 0) pct = p;
    }

    return {
        sale_type: 'ASOCIACION',
        association_id: linked ? linked.id : (customer.association_id || null),
        association_name: linked ? linked.name : (customer.association_name || ''),
        effective_commission_pct: pct
    };
}

function orderMatchesAssociation(orderMeta, association) {
    if (!orderMeta || orderMeta.sale_type !== 'ASOCIACION' || !association) return false;
    if (orderMeta.association_id !== null && orderMeta.association_id !== undefined && String(orderMeta.association_id) === String(association.id)) {
        return true;
    }
    if (!orderMeta.association_id && orderMeta.association_name && association.name) {
        return orderMeta.association_name.trim().toLowerCase() === association.name.trim().toLowerCase();
    }
    return false;
}

module.exports = {
    getDefaultAssociationCommissionPct,
    buildAssociationMap,
    findAssociationByIdOrName,
    resolveOrderSaleMeta,
    orderMatchesAssociation
};
