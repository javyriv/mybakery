// Estado global de la aplicación
const AppState = {
  currentView: 'dashboard',
  products: [],
  ingredients: [],
  customers: [],
  associations: [],
  orders: [],
  inventoryFilter: 'ALL',
  ordersPeriod: 'today',
  metricsPeriod: 'month',
  orderItemsBuilder: [],
  recipeItemsBuilder: [],
  chartInstance: null,
  activeTicketOrder: null,
  currentUser: null,
  users: [],
  settings: {}
};

// Inicialización de la aplicación al cargar el DOM
document.addEventListener('DOMContentLoaded', async () => {
  try {
    const settings = await API.getSettings();
    AppState.settings = settings || {};
    applySettingsToUI();
  } catch (e) {
    console.warn('Ajustes por defecto cargados.');
  }

  // Cargar datos iniciales
  await Promise.all([
    refreshInventoryState(),
    refreshProductsState(),
    refreshAssociationsState(),
    refreshCustomersState()
  ]);

  initAllCustomerSearchableSelects();

  if (checkAuthSession()) {
    switchView('dashboard');
  }
});

function buildCustomerOptionHtml(c) {
  const isAssoc = (c.client_type || 'VENTA_DIRECTA') === 'ASOCIACION';
  const label = c.name || '';
  const subParts = [];
  if (c.phone) subParts.push(c.phone);
  if (c.email) subParts.push(c.email);
  const sub = subParts.join(' • ');
  const badge = isAssoc ? (c.association_name || 'Asociación') : 'Venta Directa';
  const searchExtra = [
    c.name || '',
    c.phone || '',
    c.email || '',
    c.association_name || '',
    isAssoc ? 'asociacion' : 'venta directa'
  ].join(' ');

  return `<option value="${c.id}" data-label="${UI.escapeHtml(label)}" data-sub="${UI.escapeHtml(sub)}" data-badge="${UI.escapeHtml(badge)}" data-badge-type="${isAssoc ? 'ASOCIACION' : 'VENTA_DIRECTA'}" data-search="${UI.escapeHtml(searchExtra)}">${UI.escapeHtml(label)}${c.phone ? ' (' + UI.escapeHtml(c.phone) + ')' : ''}</option>`;
}

function initAllCustomerSearchableSelects() {
  UI.initSearchableSelect('orders-customer-filter', { placeholder: '🔍 Filtrar por cliente (digita nombre, tel o asociación)...' });
  UI.initSearchableSelect('cust-status-customer-select', { placeholder: '🔍 Todos los Clientes — digita para buscar uno...' });
  UI.initSearchableSelect('order-customer-select', { placeholder: '🔍 Digita nombre, teléfono o asociación del cliente...' });
  UI.initSearchableSelect('inv-customer-select', { placeholder: '🔍 Digita nombre, teléfono o asociación del cliente...' });
}

// Navegación entre Vistas
function switchView(viewName, filterParam = null) {
  if (!AppState.currentUser && viewName !== 'login') {
    UI.openModal('modal-login');
    return;
  }

  if (viewName === 'users') {
    if (AppState.currentUser && AppState.currentUser.role !== 'ADMIN') {
      UI.showToast('Solo administradores pueden gestionar usuarios', 'warning');
      return;
    }
  }

  if (viewName === 'inventory') {
    // Sección de inventario oculta temporalmente; redirigir a Recetas & Costos
    viewName = 'production';
  }

  AppState.currentView = viewName;

  // Actualizar visibilidad de secciones
  document.querySelectorAll('.app-view').forEach(el => el.style.display = 'none');
  const targetView = document.getElementById(`view-${viewName}`);
  if (targetView) targetView.style.display = 'block';

  // Actualizar estados activos en la barra de navegación móvil
  document.querySelectorAll('.bottom-nav .nav-item').forEach(btn => btn.classList.remove('active'));
  const activeBnav = document.getElementById(`bnav-${viewName}`);
  if (activeBnav) activeBnav.classList.add('active');

  // Actualizar estados en desktop nav
  document.querySelectorAll('.desktop-nav .nav-item').forEach(btn => btn.classList.remove('active'));
  const activeDnav = document.getElementById(`dnav-${viewName}`);
  if (activeDnav) activeDnav.classList.add('active');

  // Ejecutar cargadores específicos por vista
  if (viewName === 'dashboard') loadDashboard();
  if (viewName === 'production') loadProductionView();
  if (viewName === 'orders') {
    populateOrdersCustomerFilter();
    if (filterParam && typeof filterParam === 'object' && filterParam.customerId) {
      const custSel = document.getElementById('orders-customer-filter');
      if (custSel) custSel.value = String(filterParam.customerId);
      filterOrdersPeriod('all');
    } else if (filterParam) {
      filterOrdersPeriod(filterParam);
    } else {
      loadOrders();
    }
  }
  if (viewName === 'customers') {
    Promise.all([refreshAssociationsState(), refreshCustomersState()]).then(() => {
      populateCustomerStatusSelect();
      populateAssociationSelects();
      renderCustomersList();
      renderAssociationsList();
      if (filterParam === 'status') {
        switchCustomersSubTab('status');
      } else if (filterParam === 'associations') {
        switchCustomersSubTab('associations');
      } else if (filterParam && typeof filterParam === 'object' && filterParam.statusCustomerId) {
        openCustomerStatusDetail(filterParam.statusCustomerId);
      } else if (filterParam && typeof filterParam === 'object' && filterParam.statusAssociationId) {
        openAssociationStatusView(filterParam.statusAssociationId);
      } else if (filterParam === 'status_debt') {
        switchCustomersSubTab('status', { debtFilter: 'with_debt', period: 'all' });
      } else {
        switchCustomersSubTab('directory');
      }
    });
  }
  if (viewName === 'invoicing') {
    Promise.all([refreshCustomersState(), refreshAssociationsState()]).then(() => {
      loadInvoices();
    });
  }
  if (viewName === 'metrics') loadMetrics(AppState.metricsPeriod);
  if (viewName === 'users') loadUsers();

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openCustomersStatusWithDebt() {
  switchView('customers', 'status_debt');
}

// Cargar y refrescar Dashboard
async function loadDashboard() {
  try {
    const [metrics, todayOrders] = await Promise.all([
      API.getMetrics('month'),
      API.getOrders({ period: 'today' }),
      refreshCustomersState()
    ]);

    AppState.orders = todayOrders;

    // Alertas de inventario ocultas mientras el control de inventario está desactivado
    const alertCountBadge = document.getElementById('header-alert-count');
    const stockAlertBanner = document.getElementById('dashboard-stock-alert');
    if (alertCountBadge) alertCountBadge.style.display = 'none';
    if (stockAlertBanner) stockAlertBanner.style.display = 'none';

    // Estadísticas
    const pendingToday = todayOrders.filter(o => o.status !== 'ENTREGADO' && o.status !== 'CANCELADO');
    const customersWithDebt = (AppState.customers || []).filter(c => (parseFloat(c.pending_balance) || 0) > 0.01).length;
    document.getElementById('stat-orders-today').textContent = todayOrders.length;
    document.getElementById('stat-orders-today-sub').textContent = `${pendingToday.length} pendientes de entrega`;
    document.getElementById('stat-receivables').textContent = UI.formatCurrency(metrics.summary.global_receivables);
    document.getElementById('stat-month-sales').textContent = UI.formatCurrency(metrics.summary.total_revenue);
    document.getElementById('stat-month-orders').textContent = `${metrics.summary.total_orders} pedidos`;
    const debtCountEl = document.getElementById('stat-customers-debt-count');
    if (debtCountEl) debtCountEl.textContent = customersWithDebt;

    // Lista de entregas de hoy
    const listEl = document.getElementById('dashboard-today-orders-list');
    if (todayOrders.length === 0) {
      listEl.innerHTML = `
        <div style="text-align:center; padding:30px 10px; color:var(--cream-500);">
          <i class="ti ti-calendar-smile" style="font-size:36px; display:block; margin-bottom:8px; color:var(--primary-400);"></i>
          No hay entregas programadas para hoy todavía.
        </div>`;
    } else {
      listEl.innerHTML = todayOrders.map(order => renderOrderCardHtml(order, true)).join('');
    }
  } catch (err) {
    console.error('Error cargando dashboard:', err);
  }
}

// ==================== MÓDULO DE PROYECCIÓN Y COSTOS ====================
async function loadProductionView() {
  await refreshProductsState();
  const select = document.getElementById('proj-product-select');
  select.innerHTML = AppState.products.map(p => 
    `<option value="${p.id}">${p.name} (${UI.formatCurrency(p.sale_price)})`
  ).join('');

  if (AppState.products.length > 0) {
    runProductionProjection();
  } else {
    document.getElementById('projection-results-container').style.display = 'none';
  }
  renderProductsList();
}

async function runProductionProjection() {
  const select = document.getElementById('proj-product-select');
  const qtyInput = document.getElementById('proj-quantity-input');
  const resultsContainer = document.getElementById('projection-results-container');

  const productId = select.value;
  const quantity = parseFloat(qtyInput.value) || 1;

  if (!productId) {
    resultsContainer.style.display = 'none';
    return;
  }

  try {
    const data = await API.projectProduction(productId, quantity);
    const plan = data.production_plan;

    document.getElementById('proj-total-cost').textContent = UI.formatCurrency(plan.total_cost);
    const unitCost = quantity > 0 ? (plan.total_cost / quantity) : 0;
    document.getElementById('proj-unit-cost').textContent = `${UI.formatCurrency(unitCost)} c/u`;

    document.getElementById('proj-total-revenue').textContent = UI.formatCurrency(plan.expected_revenue);
    document.getElementById('proj-profit-margin').textContent = 
      `Ganancia: ${UI.formatCurrency(plan.expected_profit)} (${plan.profit_margin_pct}%)`;

    const badgeEl = document.getElementById('proj-stock-status-badge');
    const executeBtn = document.getElementById('btn-execute-production');
    if (badgeEl) badgeEl.style.display = 'none';
    if (executeBtn) executeBtn.style.display = 'none';

    const tableEl = document.getElementById('proj-ingredients-table');
    tableEl.innerHTML = plan.ingredients.map(ing => `
      <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px dashed var(--cream-200); font-size:13px;">
        <div>
          <strong>${ing.name}</strong>
          <div style="font-size:11px; color:var(--cream-700);">
            Requerido: <strong>${ing.required_quantity} ${ing.unit}</strong> • Costo unit.: ${UI.formatCurrency(ing.unit_cost)}/${ing.unit}
          </div>
        </div>
        <div style="font-weight:700; color:var(--primary-900);">
          ${UI.formatCurrency(ing.total_cost)}
        </div>
      </div>
    `).join('');

    resultsContainer.style.display = 'block';
  } catch (err) {
    resultsContainer.style.display = 'none';
    UI.showToast(err.message, 'error');
  }
}

async function executeProductionBatch() {
  const select = document.getElementById('proj-product-select');
  const qtyInput = document.getElementById('proj-quantity-input');
  const productId = select.value;
  const quantity = parseFloat(qtyInput.value) || 1;

  if (!confirm(`¿Confirmas la producción de ${quantity} unidades? Se descontará la materia prima de forma inmediata del inventario.`)) {
    return;
  }

  try {
    const res = await API.executeProduction(productId, quantity, 'Producción ejecutada desde el simulador', true);
    UI.showToast(res.message, 'success');
    await refreshInventoryState();
    runProductionProjection();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

function renderProductsList() {
  const container = document.getElementById('products-list-container');
  if (AppState.products.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:20px; color:var(--cream-500);">No hay productos registrados en el catálogo.</div>';
    return;
  }

  container.innerHTML = AppState.products.map(p => `
    <div class="item-card">
      <div class="item-card-top">
        <div>
          <div class="item-card-title">${p.name}</div>
          <div class="item-card-meta">
            ${p.category} • Rendimiento: <strong>${p.yield_quantity} ${p.yield_unit}</strong>
            ${p.raw_weight > 0 ? `• Masa cruda: <strong>${p.raw_weight} ${p.raw_weight_unit}</strong> c/u` : ''}
          </div>
        </div>
        <span class="badge badge-mint">${UI.formatCurrency(p.sale_price)}</span>
      </div>
      <div class="item-card-details">
        <div class="detail-pill">Costo Lote: <strong>${UI.formatCurrency(p.total_recipe_cost)}</strong></div>
        <div class="detail-pill" style="border-color:var(--primary-300); background:var(--primary-50);">Costo/Unidad: <strong>${UI.formatCurrency(p.unit_cost)}</strong></div>
        <div class="detail-pill" style="${p.gross_profit < 0 ? 'color:var(--danger);' : ''}">Ganancia/Unid: <strong>${UI.formatCurrency(p.gross_profit)}</strong></div>
        <div class="detail-pill" style="${p.profit_margin_pct < 0 ? 'color:var(--danger);' : ''}">Margen: <strong>${p.profit_margin_pct}%</strong></div>
        <div class="detail-pill">Ingredientes: <strong>${p.ingredients_count}</strong></div>
      </div>
      <div class="item-card-actions">
        <button class="btn btn-primary btn-sm" onclick="openRecipeQuotationModal('${p.id}')">
          <i class="ti ti-calculator"></i> Ver Receta & Cotizar
        </button>
        <button class="btn btn-secondary btn-sm" title="Editar Producto y Receta" onclick="openEditProductModal('${p.id}')">
          <i class="ti ti-edit"></i> Editar
        </button>
        <button class="btn btn-secondary btn-sm" title="Copiar / Duplicar Receta Completa" onclick="duplicateRecipe('${p.id}')">
          <i class="ti ti-copy"></i> Copiar
        </button>
        <button class="btn btn-secondary btn-sm" onclick="quickSelectProductForProjection('${p.id}')">
          <i class="ti ti-scale"></i> Proyectar
        </button>
        ${p.ingredients_count > 0 ? `
        <button class="btn btn-secondary btn-sm" title="Vaciar ingredientes de la receta" onclick="confirmDeleteRecipe('${p.id}', '${escapeQuotes(p.name)}')">
          <i class="ti ti-tools-kitchen-2-off"></i> Vaciar
        </button>` : ''}
        <button class="btn btn-danger btn-sm" title="Eliminar Producto" onclick="confirmDeleteProduct('${p.id}', '${escapeQuotes(p.name)}')">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>
  `).join('');
}

function quickSelectProductForProjection(productId) {
  document.getElementById('proj-product-select').value = productId;
  runProductionProjection();
  window.scrollTo({ top: 100, behavior: 'smooth' });
}

// Abrir modal para Editar Producto y Receta
async function openEditProductModal(productId) {
  try {
    const product = await API.getProduct(productId);
    document.getElementById('form-new-product').reset();
    document.getElementById('prod-edit-id').value = product.id;
    document.getElementById('modal-product-title').innerHTML = '<i class="ti ti-edit"></i> Editar Producto & Receta';
    document.getElementById('btn-save-product').innerHTML = '<i class="ti ti-check"></i> Actualizar Producto y Receta';

    document.getElementById('prod-name-input').value = product.name;
    document.getElementById('prod-category-select').value = product.category;
    document.getElementById('prod-price-input').value = product.sale_price;
    document.getElementById('prod-yield-qty-input').value = product.yield_quantity || 1;
    document.getElementById('prod-yield-unit-input').value = product.yield_unit || 'unidad';
    document.getElementById('prod-raw-weight-input').value = product.raw_weight || '';
    document.getElementById('prod-raw-weight-unit-select').value = product.raw_weight_unit || 'g';
    updateBatchWeightPreview();
    document.getElementById('prod-desc-input').value = product.description || '';

    // Llenar ingredientes de la receta existente
    AppState.recipeItemsBuilder = [];
    const container = document.getElementById('recipe-items-builder');
    container.innerHTML = '';

    if (Array.isArray(product.recipe) && product.recipe.length > 0) {
      product.recipe.forEach(it => {
        addRecipeItemRow(it.ingredient_id, it.recipe_quantity);
      });
    } else {
      addRecipeItemRow();
    }
    updateRecipeCostPreview();

    UI.openModal('modal-new-product');
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// Duplicar / Copiar Receta Completa
async function duplicateRecipe(productId) {
  try {
    if (!AppState.ingredients || AppState.ingredients.length === 0) {
      await refreshInventoryState();
    }
    const product = await API.getProduct(productId);
    document.getElementById('form-new-product').reset();

    // Al ser una receta clonada, el ID va vacío para que se cree como producto NUEVO
    document.getElementById('prod-edit-id').value = '';
    document.getElementById('modal-product-title').innerHTML = '<i class="ti ti-copy"></i> Duplicar / Copiar Receta';
    document.getElementById('btn-save-product').innerHTML = '<i class="ti ti-plus"></i> Guardar como Nuevo Producto & Receta';

    // Precargar datos del producto original sugiriendo "(Copia)" en el nombre
    document.getElementById('prod-name-input').value = `${product.name} (Copia)`;
    document.getElementById('prod-category-select').value = product.category;
    document.getElementById('prod-price-input').value = product.sale_price;
    document.getElementById('prod-yield-qty-input').value = product.yield_quantity || 1;
    document.getElementById('prod-yield-unit-input').value = product.yield_unit || 'unidad';
    document.getElementById('prod-raw-weight-input').value = product.raw_weight || '';
    document.getElementById('prod-raw-weight-unit-select').value = product.raw_weight_unit || 'g';
    updateBatchWeightPreview();
    document.getElementById('prod-desc-input').value = product.description || '';

    // Copiar todos los ingredientes y cantidades de la receta original
    AppState.recipeItemsBuilder = [];
    const container = document.getElementById('recipe-items-builder');
    container.innerHTML = '';

    if (Array.isArray(product.recipe) && product.recipe.length > 0) {
      product.recipe.forEach(it => {
        addRecipeItemRow(it.ingredient_id, it.recipe_quantity);
      });
    } else {
      addRecipeItemRow();
    }
    updateRecipeCostPreview();

    UI.openModal('modal-new-product');
    UI.showToast(`Receta de '${product.name}' cargada para duplicar. Ajusta el nombre o ingredientes y guárdala.`, 'info', 4000);
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// Eliminar receta de un producto
async function confirmDeleteRecipe(productId, productName) {
  if (!confirm(`¿Deseas vaciar/eliminar la receta del producto '${productName}'? Los ingredientes asociados se desvincularán del producto.`)) {
    return;
  }

  try {
    const res = await API.deleteRecipe(productId);
    UI.showToast(res.message, 'success');
    await refreshProductsState();
    loadProductionView();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// Eliminar producto por completo
async function confirmDeleteProduct(productId, productName) {
  if (!confirm(`¿Estás seguro de eliminar el producto '${productName}' y su receta del sistema?`)) {
    return;
  }

  try {
    const res = await API.deleteProduct(productId, false);
    UI.showToast(res.message, 'success');
    await refreshProductsState();
    loadProductionView();
  } catch (err) {
    if (err.data && err.data.has_orders) {
      if (confirm(`${err.data.error}\n\nPresiona 'Aceptar' para forzar la eliminación definitiva.`)) {
        try {
          const resForce = await API.deleteProduct(productId, true);
          UI.showToast(resForce.message, 'success');
          await refreshProductsState();
          loadProductionView();
        } catch (forceErr) {
          UI.showToast(forceErr.message, 'error');
        }
      }
    } else {
      UI.showToast(err.message, 'error');
    }
  }
}

function escapeQuotes(str) {
  return (str || '').replace(/'/g, "\\'");
}

// ==================== MÓDULO DE INVENTARIO ====================
async function refreshInventoryState() {
  AppState.ingredients = await API.getInventory();
}

async function refreshProductsState() {
  AppState.products = await API.getProducts();
}

async function refreshCustomersState() {
  AppState.customers = await API.getCustomers();
}

async function refreshAssociationsState() {
  try {
    AppState.associations = await API.getAssociations();
  } catch (e) {
    console.warn('Error cargando asociaciones:', e);
    AppState.associations = [];
  }
}

function filterInventoryCategory(category) {
  AppState.inventoryFilter = category;
  document.querySelectorAll('#inventory-filter-tabs .tab-chip').forEach(chip => {
    chip.classList.toggle('active', chip.textContent.includes(category) || (category === 'ALL' && chip.textContent === 'Todos'));
  });
  renderInventoryList();
}

function renderInventoryList() {
  const container = document.getElementById('inventory-list-container');
  const search = (document.getElementById('inventory-search-input').value || '').toLowerCase();

  let list = AppState.ingredients;
  if (AppState.inventoryFilter === 'ALERTS') {
    list = list.filter(i => i.current_stock <= i.min_stock);
  } else if (AppState.inventoryFilter !== 'ALL') {
    list = list.filter(i => i.category === AppState.inventoryFilter);
  }

  if (search) {
    list = list.filter(i => i.name.toLowerCase().includes(search) || i.category.toLowerCase().includes(search));
  }

  if (list.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:30px; color:var(--cream-500);">No se encontraron insumos.</div>';
    return;
  }

  container.innerHTML = list.map(item => {
    let statusBadge = '<span class="badge badge-success">Óptimo</span>';
    if (item.current_stock <= 0) {
      statusBadge = '<span class="badge badge-danger">Agotado</span>';
    } else if (item.current_stock <= item.min_stock) {
      statusBadge = '<span class="badge badge-warning">Stock Bajo</span>';
    }

    return `
      <div class="item-card ${item.current_stock <= item.min_stock ? 'alert-border' : ''}">
        <div class="item-card-top">
          <div>
            <div class="item-card-title">${item.name}</div>
            <div class="item-card-meta">${item.category} • Costo: ${UI.formatCurrency(item.cost_per_unit)} / ${item.unit}</div>
          </div>
          ${statusBadge}
        </div>
        <div class="item-card-details">
          <div class="detail-pill">Stock Actual: <strong style="font-size:15px; color:var(--primary-800);">${item.current_stock} ${item.unit}</strong></div>
          <div class="detail-pill">Mínimo Alerta: <strong>${item.min_stock} ${item.unit}</strong></div>
          <div class="detail-pill">Valor Almacén: <strong>${UI.formatCurrency(item.total_value)}</strong></div>
        </div>
        <div class="item-card-actions">
          <button class="btn btn-secondary btn-sm" onclick="openStockAdjustmentModal(${item.id})">
            <i class="ti ti-plus"></i> Ingresar / Ajustar
          </button>
          <button class="btn btn-secondary btn-sm" title="Editar Insumo" onclick="openEditIngredientModal(${item.id})">
            <i class="ti ti-edit"></i> Editar
          </button>
          <button class="btn btn-danger btn-sm btn-icon" title="Eliminar Insumo" onclick="confirmDeleteIngredient(${item.id}, '${escapeQuotes(item.name)}')">
            <i class="ti ti-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Abrir modal para Editar Insumo
function openEditIngredientModal(ingredientId) {
  const item = AppState.ingredients.find(i => i.id === ingredientId);
  if (!item) return;

  document.getElementById('form-new-ingredient').reset();
  document.getElementById('ing-edit-id').value = item.id;
  const fromRecEl = document.getElementById('ing-from-recipe');
  if (fromRecEl) fromRecEl.value = 'false';
  document.getElementById('modal-ingredient-title').innerHTML = '<i class="ti ti-edit"></i> Editar Insumo';
  document.getElementById('btn-save-ingredient').innerHTML = '<i class="ti ti-check"></i> Actualizar Insumo';

  document.getElementById('ing-name-input').value = item.name;
  document.getElementById('ing-category-select').value = item.category;
  document.getElementById('ing-unit-select').value = item.unit;
  document.getElementById('ing-cost-input').value = item.cost_per_unit;
  document.getElementById('ing-stock-input').value = item.current_stock;
  document.getElementById('ing-min-input').value = item.min_stock;

  UI.openModal('modal-new-ingredient');
}

// ==================== CATÁLOGO DE INSUMOS PARA RECETAS (SIN CONTROL DE STOCK) ====================
async function openIngredientsCatalogModal() {
  await refreshInventoryState();
  const searchEl = document.getElementById('catalog-ing-search');
  if (searchEl) searchEl.value = '';
  renderIngredientsCatalogModal();
  UI.openModal('modal-ingredients-catalog');
}

function renderIngredientsCatalogModal() {
  const container = document.getElementById('ingredients-catalog-list');
  if (!container) return;

  const search = (document.getElementById('catalog-ing-search')?.value || '').trim().toLowerCase();
  let list = AppState.ingredients || [];
  if (search) {
    list = list.filter(i =>
      (i.name || '').toLowerCase().includes(search) ||
      (i.category || '').toLowerCase().includes(search) ||
      (i.unit || '').toLowerCase().includes(search)
    );
  }

  if (list.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:24px; color:var(--cream-500);">No se encontraron insumos registrados.</div>';
    return;
  }

  container.innerHTML = list.map(item => `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; background:#fff; border:1px solid var(--cream-200); border-radius:var(--radius-sm); padding:10px 12px;">
      <div>
        <div style="font-weight:700; font-size:14px; color:var(--cream-900);">${item.name}</div>
        <div style="font-size:12px; color:var(--cream-600);">
          ${item.category || 'Otros'} • Unidad: <strong>${item.unit}</strong> • Costo: <strong style="color:var(--primary-800);">${UI.formatCurrency(item.cost_per_unit)} / ${item.unit}</strong>
        </div>
      </div>
      <div style="display:flex; gap:6px; flex-shrink:0;">
        <button class="btn btn-secondary btn-sm" title="Editar Insumo" onclick="openEditIngredientModal(${item.id})">
          <i class="ti ti-edit"></i> Editar
        </button>
        <button class="btn btn-danger btn-sm btn-icon" style="width:36px; min-height:36px;" title="Eliminar Insumo" onclick="confirmDeleteIngredient(${item.id}, '${escapeQuotes(item.name)}')">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>
  `).join('');
}

// Eliminar insumo del catálogo
async function confirmDeleteIngredient(ingredientId, name) {
  if (!confirm(`¿Estás seguro de eliminar el insumo '${name}' del catálogo?`)) {
    return;
  }

  try {
    const res = await API.deleteIngredient(ingredientId, false);
    UI.showToast(res.message, 'success');
    await refreshInventoryState();
    renderInventoryList();
    renderIngredientsCatalogModal();
    if (AppState.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    if (err.data && err.data.in_recipes) {
      if (confirm(`${err.data.error}\n\nPresiona 'Aceptar' para retirarlo de todas las recetas y eliminar el insumo.`)) {
        try {
          const resForce = await API.deleteIngredient(ingredientId, true);
          UI.showToast(resForce.message, 'success');
          await Promise.all([refreshInventoryState(), refreshProductsState()]);
          renderInventoryList();
          renderIngredientsCatalogModal();
          if (AppState.currentView === 'production') loadProductionView();
          if (AppState.currentView === 'dashboard') loadDashboard();
        } catch (forceErr) {
          UI.showToast(forceErr.message, 'error');
        }
      }
    } else {
      UI.showToast(err.message, 'error');
    }
  }
}

// ==================== MÓDULO DE PEDIDOS & AGENDA ====================
function populateOrdersCustomerFilter() {
  const select = document.getElementById('orders-customer-filter');
  if (!select) return;
  const currentVal = select.value;
  const sorted = [...(AppState.customers || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  select.innerHTML = '<option value="" data-label="👤 Cliente: Todos">👤 Cliente: Todos</option>' +
    sorted.map(c => buildCustomerOptionHtml(c)).join('');
  if (currentVal && sorted.some(c => String(c.id) === String(currentVal))) {
    select.value = currentVal;
  }
  UI.initSearchableSelect('orders-customer-filter', { placeholder: '🔍 Filtrar por cliente...' });
  UI.syncSearchableSelect('orders-customer-filter');
}

function viewCustomerOrders(customerId) {
  switchView('orders', { customerId });
}

async function loadOrders() {
  const customerFilter = document.getElementById('orders-customer-filter') ? document.getElementById('orders-customer-filter').value : '';
  const statusFilter = document.getElementById('orders-status-filter').value;
  const paymentFilter = document.getElementById('orders-payment-filter').value;
  const dateFrom = document.getElementById('orders-date-from') ? document.getElementById('orders-date-from').value : '';
  const dateTo = document.getElementById('orders-date-to') ? document.getElementById('orders-date-to').value : '';

  const params = {};
  if (customerFilter) params.customer_id = customerFilter;
  if (statusFilter) params.status = statusFilter;
  if (paymentFilter) params.payment_status = paymentFilter;

  if (dateFrom && dateTo) {
    if (dateFrom === dateTo) {
      params.date = dateFrom;
    } else {
      params.start_date = dateFrom;
      params.end_date = dateTo;
    }
  } else if (dateFrom) {
    params.date = dateFrom;
  } else if (dateTo) {
    params.date = dateTo;
  } else if (AppState.ordersPeriod && AppState.ordersPeriod !== 'all') {
    params.period = AppState.ordersPeriod;
  }

  try {
    AppState.orders = await API.getOrders(params);
    renderOrdersList();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

function filterOrdersPeriod(period) {
  AppState.ordersPeriod = period;
  const fromEl = document.getElementById('orders-date-from');
  const toEl = document.getElementById('orders-date-to');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  const clearBtn = document.getElementById('btn-clear-order-date');
  if (clearBtn) clearBtn.style.display = 'none';

  ['today', 'tomorrow', 'week', 'history', 'all'].forEach(p => {
    const btn = document.getElementById(`order-tab-${p}`);
    if (btn) btn.classList.toggle('active', p === period);
  });
  loadOrders();
}

function applyOrdersCustomDateFilter() {
  const fromEl = document.getElementById('orders-date-from');
  const toEl = document.getElementById('orders-date-to');
  const from = fromEl ? fromEl.value : '';
  const to = toEl ? toEl.value : '';

  if (!from && !to) {
    clearOrdersDateFilter();
    return;
  }

  AppState.ordersPeriod = 'custom';
  ['today', 'tomorrow', 'week', 'history', 'all'].forEach(p => {
    const btn = document.getElementById(`order-tab-${p}`);
    if (btn) btn.classList.remove('active');
  });

  const clearBtn = document.getElementById('btn-clear-order-date');
  if (clearBtn) clearBtn.style.display = 'inline-block';

  loadOrders();
}

function clearOrdersDateFilter() {
  const fromEl = document.getElementById('orders-date-from');
  const toEl = document.getElementById('orders-date-to');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  const clearBtn = document.getElementById('btn-clear-order-date');
  if (clearBtn) clearBtn.style.display = 'none';
  filterOrdersPeriod('today');
}

let ordersTotalsViewMode = 'product'; // 'product' | 'category'
let ordersTotalsCollapsed = false;
let ordersQuickItemFilter = null; // { type: 'product'|'category', key: string, label: string }

function switchOrdersTotalsMode(mode) {
  ordersTotalsViewMode = mode === 'category' ? 'category' : 'product';
  renderOrdersList();
}

function toggleOrdersTotalsCollapse() {
  ordersTotalsCollapsed = !ordersTotalsCollapsed;
  renderOrdersTotalsPanel();
}

function toggleOrdersQuickItemFilter(type, key, label) {
  if (ordersQuickItemFilter && ordersQuickItemFilter.type === type && String(ordersQuickItemFilter.key) === String(key)) {
    ordersQuickItemFilter = null;
  } else {
    ordersQuickItemFilter = { type, key: String(key), label };
  }
  renderOrdersList();
}

function clearOrdersQuickItemFilter() {
  ordersQuickItemFilter = null;
  renderOrdersList();
}

function renderOrdersTotalsPanel() {
  const panel = document.getElementById('orders-totals-panel');
  if (!panel) return;

  const allOrders = AppState.orders || [];
  if (allOrders.length === 0) {
    panel.innerHTML = '';
    return;
  }

  const statusFilterVal = document.getElementById('orders-status-filter')?.value || '';
  const includeCanceled = statusFilterVal === 'CANCELADO';
  const activeOrders = includeCanceled
    ? allOrders
    : allOrders.filter(o => o.status !== 'CANCELADO');
  const canceledCount = includeCanceled ? 0 : (allOrders.length - activeOrders.length);

  const productMap = {};
  const categoryMap = {};

  let grandUnits = 0;
  let grandDelivered = 0;
  let grandPending = 0;
  let grandAmount = 0;
  let grandPaid = 0;
  let grandBalance = 0;

  activeOrders.forEach(o => {
    const orderTotal = parseFloat(o.total_amount) || 0;
    const orderPaid = Math.min(orderTotal, Math.max(0, parseFloat(o.total_paid) || 0));
    const orderBalance = Math.max(0, Math.round((orderTotal - orderPaid) * 100) / 100);
    const payRatio = orderTotal > 0 ? Math.min(1, Math.max(0, orderPaid / orderTotal)) : 0;
    const isDelivered = o.status === 'ENTREGADO';
    const isPendingStatus = ['PENDIENTE', 'EN_PREPARACION', 'LISTO'].includes(o.status);

    grandAmount += orderTotal;
    grandPaid += orderPaid;
    grandBalance += orderBalance;

    const items = o.items || [];
    items.forEach(it => {
      const qty = parseFloat(it.quantity) || 0;
      const lineSub = parseFloat(it.subtotal) || (qty * (parseFloat(it.unit_price) || 0));
      const linePaid = lineSub * payRatio;
      const linePending = Math.max(0, lineSub - linePaid);

      const prodKey = String(it.product_id || it.product_name || 'sin-producto');
      const prodName = it.product_name || 'Producto';
      const catName = (it.product_category && String(it.product_category).trim()) || 'Sin Categoría';
      const unitLabel = it.yield_unit || 'und';

      grandUnits += qty;
      if (isDelivered) grandDelivered += qty;
      else if (isPendingStatus) grandPending += qty;

      if (!productMap[prodKey]) {
        productMap[prodKey] = {
          key: prodKey,
          name: prodName,
          category: catName,
          yield_unit: unitLabel,
          ordersSet: new Set(),
          total_units: 0,
          delivered_units: 0,
          pending_units: 0,
          status_pending: 0,
          status_baking: 0,
          status_ready: 0,
          total_amount: 0,
          paid_amount: 0,
          pending_amount: 0
        };
      }
      const pm = productMap[prodKey];
      pm.ordersSet.add(o.id);
      pm.total_units += qty;
      if (isDelivered) pm.delivered_units += qty;
      else if (isPendingStatus) {
        pm.pending_units += qty;
        if (o.status === 'PENDIENTE') pm.status_pending += qty;
        else if (o.status === 'EN_PREPARACION') pm.status_baking += qty;
        else if (o.status === 'LISTO') pm.status_ready += qty;
      }
      pm.total_amount += lineSub;
      pm.paid_amount += linePaid;
      pm.pending_amount += linePending;

      if (!categoryMap[catName]) {
        categoryMap[catName] = {
          key: catName,
          name: catName,
          productsSet: new Set(),
          ordersSet: new Set(),
          total_units: 0,
          delivered_units: 0,
          pending_units: 0,
          status_pending: 0,
          status_baking: 0,
          status_ready: 0,
          total_amount: 0,
          paid_amount: 0,
          pending_amount: 0
        };
      }
      const cm = categoryMap[catName];
      cm.productsSet.add(prodKey);
      cm.ordersSet.add(o.id);
      cm.total_units += qty;
      if (isDelivered) cm.delivered_units += qty;
      else if (isPendingStatus) {
        cm.pending_units += qty;
        if (o.status === 'PENDIENTE') cm.status_pending += qty;
        else if (o.status === 'EN_PREPARACION') cm.status_baking += qty;
        else if (o.status === 'LISTO') cm.status_ready += qty;
      }
      cm.total_amount += lineSub;
      cm.paid_amount += linePaid;
      cm.pending_amount += linePending;
    });
  });

  const round2 = (v) => Math.round((v || 0) * 100) / 100;
  grandUnits = round2(grandUnits);
  grandDelivered = round2(grandDelivered);
  grandPending = round2(grandPending);
  grandAmount = round2(grandAmount);
  grandPaid = round2(grandPaid);
  grandBalance = round2(grandBalance);

  const productRows = Object.values(productMap).sort((a, b) =>
    a.category.localeCompare(b.category) || (b.pending_units - a.pending_units) || (b.total_units - a.total_units)
  );
  const categoryRows = Object.values(categoryMap).sort((a, b) =>
    (b.pending_units - a.pending_units) || (b.total_units - a.total_units)
  );

  // Si el filtro rápido activo ya no existe en los pedidos filtrados, limpiarlo
  if (ordersQuickItemFilter) {
    const exists = ordersQuickItemFilter.type === 'product'
      ? productRows.some(r => r.key === ordersQuickItemFilter.key)
      : categoryRows.some(r => r.key === ordersQuickItemFilter.key);
    if (!exists) ordersQuickItemFilter = null;
  }

  const isCatMode = ordersTotalsViewMode === 'category';
  const rows = isCatMode ? categoryRows : productRows;

  const renderRowsHtml = () => {
    if (rows.length === 0) {
      return `<tr><td colspan="7" style="text-align:center; padding:16px; color:var(--cream-500); font-size:12px;">Sin artículos activos en el filtro actual.</td></tr>`;
    }
    return rows.map(r => {
      const filterType = isCatMode ? 'category' : 'product';
      const isSelected = ordersQuickItemFilter && ordersQuickItemFilter.type === filterType && ordersQuickItemFilter.key === r.key;
      const totUnits = round2(r.total_units);
      const delUnits = round2(r.delivered_units);
      const penUnits = round2(r.pending_units);
      const totAmt = round2(r.total_amount);
      const paidAmt = round2(r.paid_amount);
      const pendAmt = round2(r.pending_amount);

      const subDetails = [];
      if (r.status_pending > 0) subDetails.push(`<span style="color:#d97706;">🕒 ${round2(r.status_pending)}</span>`);
      if (r.status_baking > 0) subDetails.push(`<span style="color:#ea580c;">👨‍🍳 ${round2(r.status_baking)}</span>`);
      if (r.status_ready > 0) subDetails.push(`<span style="color:#0284c7;">📦 ${round2(r.status_ready)}</span>`);
      const subDetailsHtml = subDetails.length > 0
        ? `<div style="font-size:10px; margin-top:2px; display:flex; justify-content:center; gap:5px; flex-wrap:wrap;">${subDetails.join('')}</div>`
        : '';

      const metaSub = isCatMode
        ? `${r.productsSet.size} producto(s) • ${r.ordersSet.size} pedido(s)`
        : `<span style="background:var(--cream-100); color:var(--cream-700); padding:1px 6px; border-radius:4px; font-weight:600;">${r.category}</span> • ${r.ordersSet.size} pedido(s)`;

      return `
        <tr onclick="toggleOrdersQuickItemFilter('${filterType}', '${escapeQuotes(r.key)}', '${escapeQuotes(r.name)}')"
          title="Clic para filtrar los pedidos de ${escapeQuotes(r.name)}"
          style="border-bottom:1px solid var(--cream-100); cursor:pointer; background:${isSelected ? '#f0fdfa' : 'transparent'}; transition:background 0.15s;"
          onmouseover="this.style.background='#f0fdfa'"
          onmouseout="this.style.background='${isSelected ? '#f0fdfa' : 'transparent'}'">
          <td style="padding:8px 10px;">
            <div style="font-weight:700; color:var(--cream-900); font-size:12.5px; display:flex; align-items:center; gap:5px;">
              ${isSelected ? '<i class="ti ti-filter-filled" style="color:var(--primary-600); font-size:13px;"></i>' : ''}
              <span>${r.name}</span>
            </div>
            <div style="font-size:10.5px; color:var(--cream-500); margin-top:2px;">${metaSub}</div>
          </td>
          <td style="padding:8px 6px; text-align:center; white-space:nowrap;">
            <span style="font-weight:800; font-size:12px; color:var(--primary-900); background:var(--primary-50); padding:2px 8px; border-radius:6px; border:1px solid var(--primary-200); display:inline-block;">
              ${totUnits} ${isCatMode ? 'und' : r.yield_unit}
            </span>
          </td>
          <td style="padding:8px 6px; text-align:center; white-space:nowrap;">
            ${delUnits > 0
              ? `<span style="font-weight:700; font-size:12px; color:#065f46; background:#ecfdf5; padding:2px 7px; border-radius:6px; border:1px solid #a7f3d0; display:inline-block;">✓ ${delUnits}</span>`
              : `<span style="color:var(--cream-400); font-size:12px;">0</span>`}
          </td>
          <td style="padding:8px 6px; text-align:center; white-space:nowrap;">
            ${penUnits > 0
              ? `<div>
                   <span style="font-weight:700; font-size:12px; color:#9a3412; background:#fff7ed; padding:2px 7px; border-radius:6px; border:1px solid #fed7aa; display:inline-block;">⏳ ${penUnits}</span>
                   ${subDetailsHtml}
                 </div>`
              : `<span style="color:var(--success); font-weight:700; font-size:11px;">✓ 0</span>`}
          </td>
          <td style="padding:8px 8px; text-align:right; font-weight:700; color:var(--cream-900); white-space:nowrap;">
            ${UI.formatCurrency(totAmt)}
          </td>
          <td style="padding:8px 8px; text-align:right; font-weight:700; color:#059669; white-space:nowrap;">
            ${UI.formatCurrency(paidAmt)}
          </td>
          <td style="padding:8px 10px; text-align:right; font-weight:800; color:${pendAmt > 0.01 ? '#dc2626' : '#059669'}; white-space:nowrap;">
            ${UI.formatCurrency(pendAmt)}
          </td>
        </tr>
      `;
    }).join('');
  };

  panel.innerHTML = `
    <div style="background:linear-gradient(180deg, #ffffff 0%, #fcfbf9 100%); border:1.5px solid var(--primary-200); border-radius:var(--radius-md); padding:12px 14px; box-shadow:var(--shadow-sm);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:${ordersTotalsCollapsed ? '0' : '10px'};">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:14px; font-weight:800; color:var(--primary-950); display:flex; align-items:center; gap:6px;">
            <i class="ti ti-sum" style="color:var(--primary-600); font-size:18px;"></i> Totales de Pedidos
          </span>
          <span class="badge badge-mint" style="font-size:11px;">${activeOrders.length} pedido(s) • ${grandUnits} artículo(s)</span>
          ${canceledCount > 0 ? `<span class="badge badge-neutral" style="font-size:10px;">${canceledCount} cancelado(s) excl.</span>` : ''}
        </div>
        <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
          ${!ordersTotalsCollapsed ? `
            <div class="filter-tabs" style="margin-bottom:0;">
              <button type="button" class="tab-chip ${!isCatMode ? 'active' : ''}" style="font-size:11px; padding:4px 10px;" onclick="switchOrdersTotalsMode('product')">
                <i class="ti ti-cake"></i> Por Artículo
              </button>
              <button type="button" class="tab-chip ${isCatMode ? 'active' : ''}" style="font-size:11px; padding:4px 10px;" onclick="switchOrdersTotalsMode('category')">
                <i class="ti ti-category"></i> Por Categoría
              </button>
            </div>
          ` : ''}
          <button type="button" class="btn btn-secondary btn-sm" style="min-height:28px; padding:2px 8px; font-size:11px;" onclick="toggleOrdersTotalsCollapse()">
            <i class="ti ${ordersTotalsCollapsed ? 'ti-chevron-down' : 'ti-chevron-up'}"></i> ${ordersTotalsCollapsed ? 'Ver Totales' : 'Ocultar'}
          </button>
        </div>
      </div>

      ${!ordersTotalsCollapsed ? `
        <div class="stats-grid" style="margin-bottom:10px; gap:8px;">
          <div class="stat-card blue" style="padding:8px 10px;">
            <span class="stat-label" style="font-size:10px;">Total Pedidos / Unds</span>
            <span class="stat-value" style="font-size:17px;">${grandUnits} <span style="font-size:11px; font-weight:600;">unds</span></span>
            <span class="stat-sub" style="font-size:10.5px;">✅ ${grandDelivered} entreg. • ⏳ ${grandPending} pend.</span>
          </div>
          <div class="stat-card mint" style="padding:8px 10px;">
            <span class="stat-label" style="font-size:10px;">Total Monto</span>
            <span class="stat-value" style="font-size:17px;">${UI.formatCurrency(grandAmount)}</span>
            <span class="stat-sub" style="font-size:10.5px;">${activeOrders.length} pedido(s) activo(s)</span>
          </div>
          <div class="stat-card mint" style="padding:8px 10px;">
            <span class="stat-label" style="font-size:10px;">Pagado / Abonado</span>
            <span class="stat-value" style="font-size:17px; color:#059669;">${UI.formatCurrency(grandPaid)}</span>
            <span class="stat-sub" style="font-size:10.5px;">Cobrado hasta hoy</span>
          </div>
          <div class="stat-card ${grandBalance > 0.01 ? 'red' : 'mint'}" style="padding:8px 10px;">
            <span class="stat-label" style="font-size:10px;">Saldo Pendiente</span>
            <span class="stat-value" style="font-size:17px; color:${grandBalance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(grandBalance)}</span>
            <span class="stat-sub" style="font-size:10.5px;">${grandBalance > 0.01 ? 'Por cobrar' : 'Todo cancelado'}</span>
          </div>
        </div>

        <div style="overflow-x:auto; border:1px solid var(--cream-200); border-radius:var(--radius-sm); background:#fff;">
          <table style="width:100%; border-collapse:collapse; min-width:650px; font-size:12px;">
            <thead>
              <tr style="background:var(--cream-50); border-bottom:2px solid var(--cream-200); color:var(--cream-800); text-transform:uppercase; font-size:10px; letter-spacing:0.4px;">
                <th style="padding:8px 10px; text-align:left;">${isCatMode ? 'Categoría' : 'Artículo & Categoría'}</th>
                <th style="padding:8px 6px; text-align:center;">Total Pedido</th>
                <th style="padding:8px 6px; text-align:center;">Entregados</th>
                <th style="padding:8px 6px; text-align:center;">Pendientes</th>
                <th style="padding:8px 8px; text-align:right;">Total</th>
                <th style="padding:8px 8px; text-align:right;">Pagado</th>
                <th style="padding:8px 10px; text-align:right;">Saldo Pendiente</th>
              </tr>
            </thead>
            <tbody>
              ${renderRowsHtml()}
            </tbody>
            <tfoot>
              <tr style="background:var(--cream-50); border-top:2px solid var(--cream-300); font-weight:800; font-size:12px;">
                <td style="padding:8px 10px; color:var(--cream-900);">TOTAL GENERAL</td>
                <td style="padding:8px 6px; text-align:center; color:var(--primary-900);">${grandUnits}</td>
                <td style="padding:8px 6px; text-align:center; color:#059669;">✓ ${grandDelivered}</td>
                <td style="padding:8px 6px; text-align:center; color:${grandPending > 0 ? '#c2410c' : '#059669'};">${grandPending > 0 ? `⏳ ${grandPending}` : '✓ 0'}</td>
                <td style="padding:8px 8px; text-align:right; color:var(--cream-900);">${UI.formatCurrency(grandAmount)}</td>
                <td style="padding:8px 8px; text-align:right; color:#059669;">${UI.formatCurrency(grandPaid)}</td>
                <td style="padding:8px 10px; text-align:right; color:${grandBalance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(grandBalance)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <div style="font-size:11px; color:var(--cream-500); margin-top:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
          <span><i class="ti ti-click"></i> Haz clic sobre cualquier fila para filtrar los pedidos de ${isCatMode ? 'esa categoría' : 'ese artículo'}.</span>
          ${ordersQuickItemFilter ? `
            <button type="button" class="btn btn-secondary btn-sm" style="min-height:26px; padding:2px 8px; font-size:11px; background:#f0fdfa; border-color:var(--primary-300); color:var(--primary-900);" onclick="clearOrdersQuickItemFilter()">
              <i class="ti ti-filter-off"></i> Filtrando: <strong>${ordersQuickItemFilter.label}</strong> ✕
            </button>
          ` : ''}
        </div>
      ` : ''}
    </div>
  `;
}

function renderOrdersList() {
  renderOrdersTotalsPanel();

  const container = document.getElementById('orders-list-container');
  if (AppState.orders.length === 0) {
    const custVal = document.getElementById('orders-customer-filter')?.value || '';
    const showAllHint = custVal && AppState.ordersPeriod !== 'all'
      ? `<div style="margin-top:10px;"><button class="btn btn-secondary btn-sm" onclick="filterOrdersPeriod('all')"><i class="ti ti-calendar-stats"></i> Ver todos los pedidos de este cliente</button></div>`
      : '';
    container.innerHTML = `<div style="text-align:center; padding:30px; color:var(--cream-500);">No hay pedidos en este período o filtro.${showAllHint}</div>`;
    return;
  }

  let listToRender = AppState.orders;
  if (ordersQuickItemFilter) {
    listToRender = AppState.orders.filter(o => (o.items || []).some(it => {
      if (ordersQuickItemFilter.type === 'product') {
        return String(it.product_id || it.product_name || 'sin-producto') === ordersQuickItemFilter.key;
      }
      const cat = (it.product_category && String(it.product_category).trim()) || 'Sin Categoría';
      return cat === ordersQuickItemFilter.key;
    }));
  }

  if (listToRender.length === 0) {
    container.innerHTML = `<div style="text-align:center; padding:24px; color:var(--cream-500);">No hay pedidos para el filtro rápido seleccionado. <button class="btn btn-secondary btn-sm" onclick="clearOrdersQuickItemFilter()">Ver todos</button></div>`;
    return;
  }

  container.innerHTML = listToRender.map(order => renderOrderCardHtml(order)).join('');
}

function renderOrderCardHtml(order, isDashboard = false) {
  let nextStatusBtn = '';
  if (order.status === 'PENDIENTE') {
    nextStatusBtn = `<button class="btn btn-accent btn-sm" onclick="advanceOrderStatus('${order.id}', 'EN_PREPARACION')"><i class="ti ti-flame"></i> Hornear</button>`;
  } else if (order.status === 'EN_PREPARACION') {
    nextStatusBtn = `<button class="btn btn-accent btn-sm" onclick="advanceOrderStatus('${order.id}', 'LISTO')"><i class="ti ti-package"></i> Listo</button>`;
  } else if (order.status === 'LISTO') {
    nextStatusBtn = `<button class="btn btn-primary btn-sm" onclick="advanceOrderStatus('${order.id}', 'ENTREGADO')"><i class="ti ti-check"></i> Entregar</button>`;
  } else if (order.status === 'ENTREGADO') {
    nextStatusBtn = `<button class="btn btn-secondary btn-sm" title="Revertir estado a Pendiente" onclick="revertOrderToPending('${order.id}', '${escapeQuotes(order.order_number)}')"><i class="ti ti-arrow-back-up"></i> Revertir</button>`;
  }

  const payBtn = order.pending_balance > 0 
    ? `<button class="btn btn-secondary btn-sm" onclick="openPaymentModal('${order.id}')"><i class="ti ti-cash"></i> Abonar</button>`
    : '';

  const itemsList = order.items || [];
  const itemsHtml = itemsList.length > 0 
    ? `
      <div style="background: var(--cream-50); border: 1px dashed var(--cream-300); border-radius: var(--radius-sm); padding: 8px 12px; margin: 8px 0;">
        <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--primary-800); letter-spacing: 0.5px; margin-bottom: 5px; display: flex; align-items: center; gap: 5px;">
          <i class="ti ti-cake" style="color: var(--primary-600); font-size: 14px;"></i> Detalle del Pedido (${itemsList.length}):
        </div>
        <div style="display: flex; flex-direction: column; gap: 4px;">
          ${itemsList.map(it => `
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px; color: var(--cream-900); padding: 2px 0;">
              <div>
                <span style="display: inline-block; font-weight: 700; color: var(--primary-800); background: var(--primary-100); padding: 1px 6px; border-radius: 4px; font-size: 11px; margin-right: 6px;">
                  ${it.quantity}x
                </span>
                <span style="font-weight: 600;">${it.product_name || 'Producto'}</span>
                ${it.notes ? `<span style="font-size: 11px; color: var(--cream-600); margin-left: 4px;">(${it.notes})</span>` : ''}
              </div>
              <div style="font-size: 12px; font-weight: 600; color: var(--cream-700);">
                ${UI.formatCurrency(it.subtotal || (it.quantity * (it.unit_price || 0)))}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `
    : (order.items_count !== undefined && order.items_count > 0 ? `
      <div style="background: var(--cream-50); border: 1px dashed var(--cream-300); border-radius: var(--radius-sm); padding: 6px 10px; margin: 6px 0; font-size: 12px; color: var(--cream-700);">
        <i class="ti ti-basket"></i> Contiene ${order.items_count} producto(s)
      </div>
    ` : '');

  const isAssocOrder = order.sale_type === 'ASOCIACION';
  const saleBadgeHtml = isAssocOrder
    ? `<span class="badge" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; font-size:10.5px; padding:2px 7px; font-weight:700;"><i class="ti ti-building-bank"></i> ${order.association_name || 'Asociación'}${order.effective_commission_pct !== undefined && order.effective_commission_pct !== null ? ` (${order.effective_commission_pct}%)` : ''}</span>`
    : `<span class="badge" style="background:var(--cream-100); color:var(--cream-700); border:1px solid var(--cream-300); font-size:10.5px; padding:2px 7px; font-weight:600;"><i class="ti ti-shopping-bag"></i> Venta Directa</span>`;

  return `
    <div class="item-card">
      <div class="item-card-top">
        <div>
          <div class="item-card-title" style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span>${order.customer_name}</span>
            <span style="font-weight:400; color:var(--cream-500); font-size:12px;">#${order.order_number}</span>
            ${saleBadgeHtml}
          </div>
          <div class="item-card-meta">
            📅 ${UI.formatDate(order.delivery_date)} • ⏰ ${order.delivery_time || '12:00'} • ${order.delivery_type === 'DOMICILIO' ? '🛵 Domicilio' : '🏠 Retiro'}
          </div>
        </div>
        <div>
          ${UI.getStatusBadge(order.status)}
        </div>
      </div>
      <div class="item-card-details">
        <div class="detail-pill">Total: <strong>${UI.formatCurrency(order.total_amount)}</strong></div>
        <div class="detail-pill">Abonado: <strong>${UI.formatCurrency(order.total_paid)}</strong></div>
        <div class="detail-pill">Saldo: <strong style="color:${order.pending_balance > 0 ? 'var(--danger)' : 'var(--success)'}">${UI.formatCurrency(order.pending_balance)}</strong></div>
        <div class="detail-pill">${UI.getPaymentBadge(order.payment_status)}</div>
      </div>
      ${itemsHtml}
      ${order.notes ? `<div style="font-size:12px; color:var(--cream-700); font-style:italic;">📝 ${order.notes}</div>` : ''}
      <div class="item-card-actions" style="flex-wrap:wrap;">
        <button class="btn btn-secondary btn-sm btn-icon" title="Ver Recibo" onclick="openTicketModal('${order.id}')">
          <i class="ti ti-receipt"></i>
        </button>
        ${order.status !== 'CANCELADO' ? (
          isAssocOrder
            ? (order.association_id
                ? `<button class="btn btn-secondary btn-sm" style="background:#eff6ff; color:#1d4ed8; border-color:#bfdbfe;" title="Facturación directa al cliente deshabilitada. Haz clic para emitir la factura general a ${escapeQuotes(order.association_name || 'la Asociación')} con el detalle de cada cliente." onclick="openInvoiceFromOrder('${order.id}')">
                     <i class="ti ti-building-bank"></i> Facturar a ${order.association_name || 'Asociación'}
                   </button>`
                : `<button class="btn btn-secondary btn-sm" disabled style="opacity:0.65; cursor:not-allowed;" title="Pedido de asociación: asigna una asociación al editar el pedido para emitir la factura general a la asociación.">
                     <i class="ti ti-ban"></i> Solo Factura x Asociación
                   </button>`)
            : `<button class="btn btn-secondary btn-sm" title="Generar Factura Directa al Cliente" onclick="openInvoiceFromOrder('${order.id}')">
                 <i class="ti ti-file-invoice"></i> Facturar
               </button>`
        ) : ''}
        <button class="btn btn-secondary btn-sm btn-icon" title="Editar Pedido" onclick="openEditOrderModal('${order.id}')">
          <i class="ti ti-edit"></i>
        </button>
        ${payBtn}
        ${nextStatusBtn}
        <button class="btn btn-danger btn-sm btn-icon" title="Eliminar Pedido" onclick="confirmDeleteOrder('${order.id}', '${order.order_number}')">
          <i class="ti ti-trash"></i>
        </button>
      </div>
    </div>
  `;
}

// Abrir modal de Edición de Pedido
async function openEditOrderModal(orderId) {
  let order = AppState.orders.find(o => String(o.id) === String(orderId));
  if (!order) {
    try {
      order = await API.getOrder(orderId);
    } catch (e) {
      console.error('Error al obtener pedido para edición:', e);
      return;
    }
  }
  if (!order) return;

  document.getElementById('edit-order-id').value = order.id;
  document.getElementById('edit-order-header-info').textContent = `Pedido: #${order.order_number}`;
  document.getElementById('edit-order-customer-info').textContent = `Cliente: ${order.customer_name}`;
  document.getElementById('edit-order-delivery-date').value = order.delivery_date;
  document.getElementById('edit-order-delivery-time').value = order.delivery_time || '14:00';
  document.getElementById('edit-order-delivery-type').value = order.delivery_type || 'RETIRO';
  const statusEl = document.getElementById('edit-order-status');
  if (statusEl) statusEl.value = order.status || 'PENDIENTE';
  document.getElementById('edit-order-delivery-address').value = order.delivery_address || '';
  document.getElementById('edit-order-notes').value = order.notes || '';

  populateAssociationSelects();
  const editSaleSel = document.getElementById('edit-order-sale-type');
  const editAssocSel = document.getElementById('edit-order-association-select');
  if (editSaleSel) editSaleSel.value = order.sale_type === 'ASOCIACION' ? 'ASOCIACION' : 'VENTA_DIRECTA';
  if (editAssocSel) {
    if (order.association_id) {
      editAssocSel.value = String(order.association_id);
    } else if (order.association_name) {
      const m = (AppState.associations || []).find(a => (a.name || '').trim().toLowerCase() === order.association_name.trim().toLowerCase());
      editAssocSel.value = m ? String(m.id) : '';
    } else {
      editAssocSel.value = '';
    }
  }
  toggleEditOrderSaleTypeFields();

  toggleEditOrderAddressField();
  UI.openModal('modal-edit-order');
}

function toggleEditOrderSaleTypeFields() {
  const saleType = document.getElementById('edit-order-sale-type')?.value || 'VENTA_DIRECTA';
  const group = document.getElementById('edit-order-association-group');
  if (group) group.style.display = saleType === 'ASOCIACION' ? 'block' : 'none';
}

function toggleEditOrderAddressField() {
  const type = document.getElementById('edit-order-delivery-type').value;
  document.getElementById('edit-order-address-group').style.display = type === 'DOMICILIO' ? 'block' : 'none';
}

async function submitEditOrder(e) {
  e.preventDefault();
  const orderId = document.getElementById('edit-order-id').value;
  const deliveryDate = document.getElementById('edit-order-delivery-date').value;
  const deliveryTime = document.getElementById('edit-order-delivery-time').value;
  const deliveryType = document.getElementById('edit-order-delivery-type').value;
  const orderStatus = document.getElementById('edit-order-status')?.value;
  const deliveryAddress = document.getElementById('edit-order-delivery-address').value;
  const notes = document.getElementById('edit-order-notes').value;
  const saleType = document.getElementById('edit-order-sale-type')?.value || 'VENTA_DIRECTA';
  const assocSel = document.getElementById('edit-order-association-select');
  const assocId = (saleType === 'ASOCIACION' && assocSel && assocSel.value) ? assocSel.value : null;

  if (saleType === 'ASOCIACION' && !assocId && (AppState.associations || []).length > 0) {
    UI.showToast('Por favor selecciona la asociación para este pedido.', 'warning');
    if (assocSel) assocSel.focus();
    return;
  }

  const assocObj = assocId ? (AppState.associations || []).find(a => String(a.id) === String(assocId)) : null;

  try {
    await API.updateOrder(orderId, {
      delivery_date: deliveryDate,
      delivery_time: deliveryTime,
      delivery_type: deliveryType,
      delivery_address: deliveryAddress,
      notes: notes,
      status: orderStatus,
      sale_type: saleType,
      association_id: assocId ? Number(assocId) : null,
      association_name: assocObj ? assocObj.name : '',
      association_commission_pct: assocObj ? parseFloat(assocObj.commission_pct) : null
    });

    UI.showToast('Pedido actualizado con éxito', 'success');
    UI.closeModal('modal-edit-order');
    await Promise.all([refreshCustomersState(), refreshAssociationsState()]);

    if (AppState.currentView === 'dashboard') loadDashboard();
    else if (AppState.currentView === 'orders') loadOrders();
    else if (AppState.currentView === 'customers') {
      renderCustomersList();
      renderAssociationsList();
      if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function advanceOrderStatus(orderId, newStatus) {
  try {
    const res = await API.updateOrderStatus(orderId, newStatus);
    UI.showToast(res.message, 'success');
    if (AppState.currentView === 'dashboard') loadDashboard();
    else loadOrders();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function revertOrderToPending(orderId, orderNumber) {
  if (!confirm(`¿Deseas revertir el pedido #${orderNumber} al estado PENDIENTE?`)) return;
  await advanceOrderStatus(orderId, 'PENDIENTE');
}

// Eliminar pedido
async function confirmDeleteOrder(orderId, orderNumber) {
  if (!confirm(`¿Deseas eliminar el pedido #${orderNumber}?`)) {
    return;
  }

  try {
    const res = await API.deleteOrder(orderId);
    UI.showToast(res.message, 'success');
    await refreshCustomersState();

    if (AppState.currentView === 'dashboard') loadDashboard();
    else if (AppState.currentView === 'orders') loadOrders();
    else if (AppState.currentView === 'metrics') {
      await loadMetrics(activeMetricsOptions || 'month');
      const detModal = document.getElementById('modal-product-orders-detail');
      if (detModal && detModal.classList.contains('open') && activeProductDetailId !== null) {
        openProductOrdersDetailModal(activeProductDetailId, true);
      }
    }
    else if (AppState.currentView === 'customers') {
      renderCustomersList();
      if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// ==================== MÓDULO DE CLIENTES & ESTATUS / ESTADO DE CUENTA ====================
let activeCustomersSubTab = 'directory';
let activeCustomerStatusOptions = { period: 'month' };
let currentCustomerStatusData = null;

function populateCustomerStatusSelect() {
  const select = document.getElementById('cust-status-customer-select');
  if (!select) return;
  const currentVal = select.value;
  const sorted = [...(AppState.customers || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  select.innerHTML = '<option value="" data-label="📊 Todos los Clientes (Resumen General)">📊 Todos los Clientes (Resumen General)</option>' +
    sorted.map(c => buildCustomerOptionHtml(c)).join('');
  if (currentVal && sorted.some(c => String(c.id) === String(currentVal))) {
    select.value = currentVal;
  }
  UI.initSearchableSelect('cust-status-customer-select', { placeholder: '🔍 Todos los Clientes — digita para buscar uno...' });
  UI.syncSearchableSelect('cust-status-customer-select');
}

function populateAssociationSelects() {
  const list = [...(AppState.associations || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  const optionsHtml = '<option value="">-- Seleccionar Asociación --</option>' +
    list.map(a => `<option value="${a.id}" data-pct="${a.commission_pct}" data-name="${escapeQuotes(a.name)}">${a.name} (${a.commission_pct}%)</option>`).join('');

  ['cust-association-select', 'order-association-select', 'edit-order-association-select'].forEach(id => {
    const sel = document.getElementById(id);
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = optionsHtml;
    if (prev && list.some(a => String(a.id) === String(prev))) sel.value = prev;
  });

  const statusAssocSel = document.getElementById('cust-status-association-filter');
  if (statusAssocSel) {
    const prev = statusAssocSel.value;
    statusAssocSel.innerHTML = '<option value="all">🏢 Todas las Asociaciones</option>' +
      list.map(a => `<option value="${a.id}">🏢 ${a.name} (${a.commission_pct}%)</option>`).join('');
    if (prev && prev !== 'all' && list.some(a => String(a.id) === String(prev))) statusAssocSel.value = prev;
  }
}

function onCustomerAssociationSelectChange() {
  const sel = document.getElementById('cust-association-select');
  const pctEl = document.getElementById('cust-association-pct-input');
  const hiddenNameEl = document.getElementById('cust-association-name-input');
  if (!sel) return;
  const opt = sel.options[sel.selectedIndex];
  if (opt && sel.value) {
    const assocPct = opt.dataset.pct;
    if (pctEl) pctEl.placeholder = `Asoc: ${assocPct}%`;
    if (hiddenNameEl) hiddenNameEl.value = opt.dataset.name || '';
  } else {
    if (pctEl) pctEl.placeholder = `Defecto: ${getDefaultAssociationPct()}%`;
    if (hiddenNameEl) hiddenNameEl.value = '';
  }
}

function renderAssociationsList() {
  const container = document.getElementById('associations-list-container');
  if (!container) return;

  const search = (document.getElementById('associations-search-input')?.value || '').trim().toLowerCase();
  let list = AppState.associations || [];
  if (search) {
    list = list.filter(a =>
      (a.name || '').toLowerCase().includes(search) ||
      (a.contact_name || '').toLowerCase().includes(search) ||
      (a.email || '').toLowerCase().includes(search) ||
      (a.phone || '').toLowerCase().includes(search)
    );
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:32px 16px; color:var(--cream-500); background:var(--cream-50); border-radius:var(--radius-md); border:1px dashed var(--cream-300);">
        <i class="ti ti-building-bank" style="font-size:32px; display:block; margin-bottom:8px; color:var(--cream-400);"></i>
        <div style="font-weight:700; color:var(--cream-700); margin-bottom:4px;">Aún no hay asociaciones registradas</div>
        <div style="font-size:12px; margin-bottom:12px;">Crea una asociación con su correo, WhatsApp y porcentaje de retribución para asignar clientes y generar estados de cuenta directos.</div>
        <button class="btn btn-primary btn-sm" onclick="openNewAssociationModal(false)">
          <i class="ti ti-plus"></i> Agregar Primera Asociación
        </button>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map(a => {
    const cleanPhone = a.phone ? a.phone.replace(/[^0-9]/g, '') : '';
    const waLink = cleanPhone ? `https://wa.me/${cleanPhone}` : null;
    return `
      <div class="item-card">
        <div class="item-card-top">
          <div>
            <div class="item-card-title" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span><i class="ti ti-building-bank" style="color:var(--primary-600);"></i> ${a.name}</span>
              <span class="badge badge-info" style="font-size:11px;">Retribución: ${a.commission_pct}%</span>
            </div>
            <div class="item-card-meta" style="margin-top:3px;">
              ${a.contact_name ? `👤 ${a.contact_name} • ` : ''}
              📱 ${a.phone || 'Sin WhatsApp'} • 📧 ${a.email || 'Sin correo'}
            </div>
          </div>
          <span class="badge badge-mint">${a.clients_count || 0} cliente(s)</span>
        </div>
        <div class="item-card-details">
          <div class="detail-pill">Compras Clientes: <strong>${a.total_orders || 0}</strong></div>
          <div class="detail-pill">Ventas Totales: <strong>${UI.formatCurrency(a.total_purchases || 0)}</strong></div>
          <div class="detail-pill" style="background:#eff6ff; border-color:#bfdbfe;">Retribución (${a.commission_pct}%): <strong style="color:#1d4ed8;">${UI.formatCurrency(a.total_commission || 0)}</strong></div>
          <div class="detail-pill">Saldo Clientes: <strong style="color:${(a.pending_balance || 0) > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(a.pending_balance || 0)}</strong></div>
        </div>
        ${a.notes ? `<div style="font-size:12px; color:var(--cream-700);">📌 ${a.notes}</div>` : ''}
        <div class="item-card-actions" style="flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openAssociationStatementById(${a.id}, false)" title="Generar Estado de Cuenta PDF y enviar al correo o WhatsApp de la asociación">
            <i class="ti ti-file-type-pdf"></i> Estado Cuenta PDF
          </button>
          <button class="btn btn-accent btn-sm" onclick="openAssociationStatusView(${a.id})">
            <i class="ti ti-report-money"></i> Ver Estatus x Período
          </button>
          ${waLink ? `
            <a href="${waLink}" target="_blank" class="btn btn-secondary btn-sm" style="color:#059669;">
              <i class="ti ti-brand-whatsapp"></i> WhatsApp
            </a>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="openEditAssociationModal(${a.id})">
            <i class="ti ti-edit"></i> Editar
          </button>
          <button class="btn btn-danger btn-sm btn-icon" title="Eliminar Asociación" onclick="confirmDeleteAssociation(${a.id}, '${escapeQuotes(a.name)}')">
            <i class="ti ti-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

function openNewAssociationModal(source = false) {
  document.getElementById('form-association').reset();
  document.getElementById('assoc-edit-id').value = '';
  const sourceKey = source === true ? 'customer' : (source || 'false');
  document.getElementById('assoc-from-customer').value = sourceKey;
  document.getElementById('assoc-pct-input').value = getDefaultAssociationPct();
  document.getElementById('modal-association-title').innerHTML = '<i class="ti ti-building-bank"></i> Nueva Asociación';
  document.getElementById('btn-save-association').innerHTML = sourceKey !== 'false'
    ? '<i class="ti ti-check"></i> Guardar y Seleccionar'
    : '<i class="ti ti-check"></i> Guardar Asociación';
  UI.openModal('modal-association');
}

function openEditAssociationModal(assocId) {
  const assoc = (AppState.associations || []).find(a => String(a.id) === String(assocId));
  if (!assoc) return;
  document.getElementById('form-association').reset();
  document.getElementById('assoc-edit-id').value = assoc.id;
  document.getElementById('assoc-from-customer').value = 'false';
  document.getElementById('assoc-name-input').value = assoc.name || '';
  document.getElementById('assoc-contact-input').value = assoc.contact_name || '';
  document.getElementById('assoc-phone-input').value = assoc.phone || '';
  document.getElementById('assoc-email-input').value = assoc.email || '';
  document.getElementById('assoc-pct-input').value = assoc.commission_pct ?? getDefaultAssociationPct();
  document.getElementById('assoc-notes-input').value = assoc.notes || '';
  document.getElementById('modal-association-title').innerHTML = '<i class="ti ti-edit"></i> Editar Asociación';
  document.getElementById('btn-save-association').innerHTML = '<i class="ti ti-check"></i> Actualizar Asociación';
  UI.openModal('modal-association');
}

async function submitAssociation(e) {
  e.preventDefault();
  const editId = document.getElementById('assoc-edit-id').value;
  const sourceKey = document.getElementById('assoc-from-customer')?.value || 'false';
  const payload = {
    name: document.getElementById('assoc-name-input').value.trim(),
    contact_name: document.getElementById('assoc-contact-input').value.trim(),
    phone: document.getElementById('assoc-phone-input').value.trim(),
    email: document.getElementById('assoc-email-input').value.trim(),
    commission_pct: parseFloat(document.getElementById('assoc-pct-input').value),
    notes: document.getElementById('assoc-notes-input').value.trim()
  };

  try {
    let saved = null;
    if (editId) {
      saved = await API.updateAssociation(editId, payload);
      UI.showToast('Asociación actualizada con éxito', 'success');
    } else {
      saved = await API.createAssociation(payload);
      UI.showToast(`Asociación '${payload.name}' creada con éxito`, 'success');
    }

    UI.closeModal('modal-association');
    await Promise.all([refreshAssociationsState(), refreshCustomersState()]);
    populateAssociationSelects();
    renderAssociationsList();
    renderCustomersList();

    if (saved && saved.id) {
      if (sourceKey === 'true' || sourceKey === 'customer') {
        const sel = document.getElementById('cust-association-select');
        if (sel) {
          sel.value = String(saved.id);
          onCustomerAssociationSelectChange();
        }
      } else if (sourceKey === 'order') {
        const saleSel = document.getElementById('order-sale-type');
        const sel = document.getElementById('order-association-select');
        if (saleSel) saleSel.value = 'ASOCIACION';
        toggleOrderSaleTypeFields();
        if (sel) {
          sel.value = String(saved.id);
          updateOrderAssociationHint();
        }
      } else if (sourceKey === 'edit-order') {
        const saleSel = document.getElementById('edit-order-sale-type');
        const sel = document.getElementById('edit-order-association-select');
        if (saleSel) saleSel.value = 'ASOCIACION';
        toggleEditOrderSaleTypeFields();
        if (sel) sel.value = String(saved.id);
      }
    }

    if (AppState.currentView === 'customers' && activeCustomersSubTab === 'status') {
      loadCustomerStatusReport();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function confirmDeleteAssociation(assocId, name) {
  if (!confirm(`¿Deseas eliminar la asociación '${name}'? Los clientes asignados seguirán existiendo pero quedarán sin asociación vinculada.`)) {
    return;
  }
  try {
    const res = await API.deleteAssociation(assocId);
    UI.showToast(res.message || 'Asociación eliminada', 'success');
    await Promise.all([refreshAssociationsState(), refreshCustomersState()]);
    populateAssociationSelects();
    renderAssociationsList();
    renderCustomersList();
    if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

function openAssociationStatusView(assocId) {
  const custSel = document.getElementById('cust-status-customer-select');
  const assocSel = document.getElementById('cust-status-association-filter');
  const typeSel = document.getElementById('cust-status-type-filter');
  const debtSel = document.getElementById('cust-status-debt-filter');
  if (custSel) custSel.value = '';
  if (typeSel) typeSel.value = 'ASOCIACION';
  if (debtSel) debtSel.value = 'all';
  if (assocSel) assocSel.value = String(assocId);
  switchCustomersSubTab('status', { associationId: assocId, period: 'month' });
}

function onStatusCustomerSelectChange() {
  const custSel = document.getElementById('cust-status-customer-select');
  const assocSel = document.getElementById('cust-status-association-filter');
  if (custSel && custSel.value && assocSel) {
    assocSel.value = 'all';
  }
  loadCustomerStatusReport();
}

function onStatusAssociationSelectChange() {
  const custSel = document.getElementById('cust-status-customer-select');
  const assocSel = document.getElementById('cust-status-association-filter');
  const typeSel = document.getElementById('cust-status-type-filter');
  if (assocSel && assocSel.value && assocSel.value !== 'all') {
    if (custSel) custSel.value = '';
    if (typeSel) typeSel.value = 'ASOCIACION';
  }
  loadCustomerStatusReport();
}

function switchCustomersSubTab(tab, opts = {}) {
  activeCustomersSubTab = tab;
  const isDir = tab === 'directory';
  const isAssoc = tab === 'associations';
  const isStatus = tab === 'status';

  const tabDir = document.getElementById('cust-subtab-directory');
  const tabAssoc = document.getElementById('cust-subtab-associations');
  const tabStatus = document.getElementById('cust-subtab-status');
  const subDir = document.getElementById('customers-subview-directory');
  const subAssoc = document.getElementById('customers-subview-associations');
  const subStatus = document.getElementById('customers-subview-status');

  if (tabDir) tabDir.classList.toggle('active', isDir);
  if (tabAssoc) tabAssoc.classList.toggle('active', isAssoc);
  if (tabStatus) tabStatus.classList.toggle('active', isStatus);
  if (subDir) subDir.style.display = isDir ? 'block' : 'none';
  if (subAssoc) subAssoc.style.display = isAssoc ? 'block' : 'none';
  if (subStatus) subStatus.style.display = isStatus ? 'block' : 'none';

  if (isStatus) {
    populateCustomerStatusSelect();
    populateAssociationSelects();
    if (opts.customerId !== undefined) {
      const sel = document.getElementById('cust-status-customer-select');
      if (sel) sel.value = opts.customerId ? String(opts.customerId) : '';
      const aSel = document.getElementById('cust-status-association-filter');
      if (opts.customerId && aSel) aSel.value = 'all';
    }
    if (opts.associationId !== undefined) {
      const aSel = document.getElementById('cust-status-association-filter');
      if (aSel) aSel.value = opts.associationId ? String(opts.associationId) : 'all';
      const sel = document.getElementById('cust-status-customer-select');
      if (opts.associationId && sel) sel.value = '';
    }
    if (opts.debtFilter !== undefined) {
      const debtSel = document.getElementById('cust-status-debt-filter');
      if (debtSel) debtSel.value = opts.debtFilter;
    }
    if (opts.period) {
      filterCustomerStatusPeriod(opts.period);
    } else {
      loadCustomerStatusReport();
    }
  } else if (isAssoc) {
    refreshAssociationsState().then(() => renderAssociationsList());
  } else {
    renderCustomersList();
  }
}

function openCustomerStatusDetail(customerId) {
  const sel = document.getElementById('cust-status-customer-select');
  const debtSel = document.getElementById('cust-status-debt-filter');
  const typeSel = document.getElementById('cust-status-type-filter');
  const assocSel = document.getElementById('cust-status-association-filter');
  if (debtSel) debtSel.value = 'all';
  if (typeSel) typeSel.value = 'all';
  if (assocSel) assocSel.value = 'all';
  if (sel) sel.value = String(customerId);
  switchCustomersSubTab('status', { customerId, debtFilter: 'all', period: 'all' });
}

function filterCustomerStatusPeriod(period) {
  activeCustomerStatusOptions = { period };
  const fromEl = document.getElementById('cust-status-date-from');
  const toEl = document.getElementById('cust-status-date-to');
  const monthEl = document.getElementById('cust-status-month-picker');
  const clearBtn = document.getElementById('btn-clear-cust-status-range');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (monthEl) monthEl.value = '';
  if (clearBtn) clearBtn.style.display = 'none';

  ['today', 'week', 'month', 'prev_month', 'all'].forEach(p => {
    const btn = document.getElementById(`cust-status-period-${p}`);
    if (btn) btn.classList.toggle('active', p === period);
  });

  loadCustomerStatusReport();
}

function filterCustomerStatusByMonth(monthStr) {
  if (!monthStr) return;
  const [y, m] = monthStr.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const from = `${monthStr}-01`;
  const to = `${monthStr}-${String(lastDay).padStart(2, '0')}`;

  const fromEl = document.getElementById('cust-status-date-from');
  const toEl = document.getElementById('cust-status-date-to');
  const clearBtn = document.getElementById('btn-clear-cust-status-range');
  if (fromEl) fromEl.value = from;
  if (toEl) toEl.value = to;
  if (clearBtn) clearBtn.style.display = 'inline-block';

  ['today', 'week', 'month', 'prev_month', 'all'].forEach(p => {
    const btn = document.getElementById(`cust-status-period-${p}`);
    if (btn) btn.classList.remove('active');
  });

  activeCustomerStatusOptions = { start_date: from, end_date: to };
  loadCustomerStatusReport();
}

function applyCustomerStatusCustomRange() {
  const fromEl = document.getElementById('cust-status-date-from');
  const toEl = document.getElementById('cust-status-date-to');
  let from = fromEl ? fromEl.value : '';
  let to = toEl ? toEl.value : '';

  if (!from && !to) {
    UI.showToast('Por favor selecciona una fecha o rango.', 'warning');
    return;
  }
  if (from && !to) to = from;
  if (!from && to) from = to;

  const monthEl = document.getElementById('cust-status-month-picker');
  const clearBtn = document.getElementById('btn-clear-cust-status-range');
  if (monthEl) monthEl.value = '';
  if (clearBtn) clearBtn.style.display = 'inline-block';

  ['today', 'week', 'month', 'prev_month', 'all'].forEach(p => {
    const btn = document.getElementById(`cust-status-period-${p}`);
    if (btn) btn.classList.remove('active');
  });

  activeCustomerStatusOptions = { start_date: from, end_date: to };
  loadCustomerStatusReport();
}

function clearCustomerStatusCustomRange() {
  filterCustomerStatusPeriod('month');
}

let activeCustomersDirectoryType = 'ALL';
let activeStatementContext = null;

function getDefaultAssociationPct() {
  const raw = AppState.settings && AppState.settings.association_commission_pct;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = parseFloat(raw);
    if (!isNaN(parsed) && parsed >= 0) return parsed;
  }
  return 10;
}

function getClientTypeBadgeHtml(c) {
  const isAssoc = (c.client_type || 'VENTA_DIRECTA') === 'ASOCIACION';
  if (isAssoc) {
    const pct = c.effective_commission_pct !== undefined ? c.effective_commission_pct : getDefaultAssociationPct();
    const assocLabel = c.association_name ? c.association_name : 'Asociación';
    return `<span class="badge badge-info" style="font-size:10px; text-transform:none;"><i class="ti ti-building"></i> ${assocLabel} (${pct}%)</span>`;
  }
  return `<span class="badge badge-neutral" style="font-size:10px; text-transform:none;"><i class="ti ti-shopping-bag"></i> Venta Directa</span>`;
}

function filterCustomersDirectoryType(type) {
  activeCustomersDirectoryType = type;
  ['ALL', 'VENTA_DIRECTA', 'ASOCIACION'].forEach(t => {
    const btn = document.getElementById(`cust-dir-type-${t}`);
    if (btn) btn.classList.toggle('active', t === type);
  });
  renderCustomersList();
}

async function openAssociationPctQuickConfig() {
  const current = getDefaultAssociationPct();
  const input = prompt(
    `Porcentaje de retribución por defecto para clientes de Asociación (%):\n\n(Actualmente: ${current}% — aplica a los clientes de Asociación que no tengan un porcentaje personalizado)`,
    String(current)
  );
  if (input === null) return;
  const val = parseFloat(input);
  if (isNaN(val) || val < 0 || val > 100) {
    UI.showToast('Ingresa un porcentaje válido entre 0 y 100.', 'warning');
    return;
  }
  try {
    const updatedSettings = { ...(AppState.settings || {}), association_commission_pct: String(val) };
    await API.saveSettings(updatedSettings);
    AppState.settings = updatedSettings;
    applySettingsToUI();
    await refreshCustomersState();
    renderCustomersList();
    if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    UI.showToast(`Retribución por defecto para Asociación actualizada a ${val}%`, 'success');
  } catch (err) {
    UI.showToast('Error guardando porcentaje: ' + err.message, 'error');
  }
}

function toggleCustomerAssociationFields() {
  const typeEl = document.getElementById('cust-client-type-select');
  const box = document.getElementById('cust-association-fields');
  if (!typeEl || !box) return;
  box.style.display = typeEl.value === 'ASOCIACION' ? 'block' : 'none';
  const hint = document.getElementById('cust-modal-default-pct-hint');
  if (hint) hint.textContent = `${getDefaultAssociationPct()}%`;
}

function getActiveCustomerStatusPeriodLabel() {
  const opts = activeCustomerStatusOptions || { period: 'month' };
  const monthEl = document.getElementById('cust-status-month-picker');
  if (monthEl && monthEl.value) {
    const [y, m] = monthEl.value.split('-').map(Number);
    const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return `${months[(m - 1) % 12]} ${y}`;
  }
  if (opts.start_date && opts.end_date) {
    return `${UI.formatDate(opts.start_date)} al ${UI.formatDate(opts.end_date)}`;
  }
  if (opts.date) return UI.formatDate(opts.date);
  if (opts.period === 'today') return `Hoy (${UI.formatDate(UI.getLocalToday())})`;
  if (opts.period === 'week') return 'Últimos 7 días';
  if (opts.period === 'month') {
    const now = new Date();
    const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return `${months[now.getMonth()]} ${now.getFullYear()} (Este Mes)`;
  }
  if (opts.period === 'prev_month') {
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    return `${months[prev.getMonth()]} ${prev.getFullYear()} (Mes Anterior)`;
  }
  return 'Histórico Total';
}

let currentAssociationStatementData = null;

async function loadCustomerStatusReport() {
  const container = document.getElementById('cust-status-report-container');
  if (!container) return;

  const customerId = document.getElementById('cust-status-customer-select')?.value || '';
  const associationId = document.getElementById('cust-status-association-filter')?.value || 'all';
  const clientType = document.getElementById('cust-status-type-filter')?.value || 'all';
  const debtFilter = document.getElementById('cust-status-debt-filter')?.value || 'all';

  const params = { ...activeCustomerStatusOptions };
  if (debtFilter && debtFilter !== 'all') params.debt_filter = debtFilter;

  // Si se seleccionó una asociación específica (y no un cliente individual), mostrar el estado de cuenta de esa asociación
  if (!customerId && associationId && associationId !== 'all') {
    try {
      const assocData = await API.getAssociationStatement(associationId, params);
      currentAssociationStatementData = assocData;
      currentCustomerStatusData = null;
      renderAssociationStatusReport(assocData);
    } catch (err) {
      UI.showToast('Error cargando estado de cuenta de asociación: ' + err.message, 'error');
      container.innerHTML = `<div style="text-align:center; padding:24px; color:var(--danger);">Error al cargar el estado de cuenta de la asociación.</div>`;
    }
    return;
  }

  currentAssociationStatementData = null;
  if (customerId) params.customer_id = customerId;
  else if (clientType && clientType !== 'all') params.client_type = clientType;

  try {
    const data = await API.getCustomerStatus(params);
    currentCustomerStatusData = data;
    renderCustomerStatusReport(data);
  } catch (err) {
    UI.showToast('Error cargando estatus de cliente: ' + err.message, 'error');
    container.innerHTML = `<div style="text-align:center; padding:24px; color:var(--danger);">Error al cargar el estado de cuenta.</div>`;
  }
}

function renderAssociationStatusReport(data) {
  const container = document.getElementById('cust-status-report-container');
  if (!container || !data || !data.association) return;

  const a = data.association;
  const s = data.summary || {};
  const clients = data.clients || [];
  const orders = data.orders || [];

  const clientsRowsHtml = clients.length > 0 ? clients.map(c => `
    <tr style="border-bottom:1px solid var(--cream-100);">
      <td style="padding:10px 8px;">
        <div style="font-weight:700; color:var(--cream-900);">${c.name}</div>
        <div style="font-size:11px; color:var(--cream-500);">${c.phone || 'Sin teléfono'}${c.email ? ' • ' + c.email : ''}</div>
      </td>
      <td style="padding:10px 8px; text-align:center;">
        <span class="badge badge-mint" style="font-size:11px;">${c.total_orders} compra(s)</span>
      </td>
      <td style="padding:10px 8px; text-align:right; font-weight:700;">${UI.formatCurrency(c.total_purchases)}</td>
      <td style="padding:10px 8px; text-align:right; color:#059669; font-weight:600;">${UI.formatCurrency(c.total_paid)}</td>
      <td style="padding:10px 8px; text-align:right;">
        ${c.pending_balance > 0.01 ? `<strong style="color:#dc2626;">${UI.formatCurrency(c.pending_balance)}</strong>` : '<span class="badge badge-success">Al Día</span>'}
      </td>
      <td style="padding:10px 8px; text-align:right; font-weight:800; color:#1d4ed8;">
        ${UI.formatCurrency(c.association_commission_amount)} <span style="font-size:10px; font-weight:600;">(${c.effective_commission_pct}%)</span>
      </td>
      <td style="padding:10px 8px; text-align:center; white-space:nowrap;">
        <button class="btn btn-secondary btn-sm" style="min-height:30px; padding:2px 8px; font-size:11px;" onclick="openCustomerStatementById(${c.id}, true)">
          <i class="ti ti-file-type-pdf"></i> PDF
        </button>
        <button class="btn btn-primary btn-sm" style="min-height:30px; padding:2px 8px; font-size:11px;" onclick="selectCustomerInStatus(${c.id})">
          <i class="ti ti-eye"></i>
        </button>
      </td>
    </tr>
  `).join('') : `
    <tr>
      <td colspan="7" style="text-align:center; padding:22px; color:var(--cream-500);">
        No hay clientes asignados a esta asociación (o sin resultados para el filtro actual).
      </td>
    </tr>
  `;

  const ordersRowsHtml = orders.length > 0 ? orders.map(o => {
    const isCanceled = o.status === 'CANCELADO';
    const itemsStr = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ') || 'Sin detalle';
    const bal = Math.max(0, Math.round(((parseFloat(o.total_amount) || 0) - (parseFloat(o.total_paid) || 0)) * 100) / 100);
    return `
      <tr style="border-bottom:1px solid var(--cream-100); ${isCanceled ? 'opacity:0.55;' : ''}">
        <td style="padding:8px; white-space:nowrap;">
          <div style="font-weight:700;">📅 ${UI.formatDate(o.delivery_date)}</div>
          <div style="font-size:10px; color:var(--cream-500);">#${o.order_number}</div>
        </td>
        <td style="padding:8px; font-weight:700; color:var(--cream-900);">${o.customer_name}</td>
        <td style="padding:8px; font-size:12px; color:var(--cream-700);">${itemsStr}</td>
        <td style="padding:8px; text-align:right; font-weight:700;">${UI.formatCurrency(o.total_amount)}</td>
        <td style="padding:8px; text-align:right; color:${!isCanceled && bal > 0.01 ? '#dc2626' : '#059669'}; font-weight:700;">
          ${isCanceled ? 'Cancelado' : (bal > 0.01 ? UI.formatCurrency(bal) : 'Pagado')}
        </td>
        <td style="padding:8px; text-align:right; font-weight:700; color:#1d4ed8;">
          ${isCanceled ? '—' : UI.formatCurrency(o.order_commission || 0)}
        </td>
      </tr>
    `;
  }).join('') : `
    <tr>
      <td colspan="6" style="text-align:center; padding:22px; color:var(--cream-500);">
        No se registran ventas a clientes de esta asociación en el período seleccionado.
      </td>
    </tr>
  `;

  container.innerHTML = `
    <!-- Encabezado de la Asociación -->
    <div style="background:#eff6ff; border:1px solid #93c5fd; border-radius:var(--radius-md); padding:14px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
      <div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:18px; font-weight:800; color:#1e3a8a;"><i class="ti ti-building-bank"></i> ${a.name}</span>
          <span class="badge badge-info" style="font-size:11px;">Retribución: ${a.commission_pct}%</span>
          <span class="badge badge-mint" style="font-size:11px;">${s.total_clients || 0} cliente(s)</span>
        </div>
        <div style="font-size:12px; color:#1e40af; margin-top:4px;">
          ${a.contact_name ? `👤 ${a.contact_name} • ` : ''}📱 ${a.phone || 'Sin WhatsApp'} • 📧 ${a.email || 'Sin correo'}
        </div>
        ${a.notes ? `<div style="font-size:11px; color:#3b82f6; margin-top:2px;">📌 ${a.notes}</div>` : ''}
      </div>
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button class="btn btn-primary btn-sm" onclick="openCurrentStatementModal()">
          <i class="ti ti-file-type-pdf"></i> Generar Estado de Cuenta PDF / Enviar a Asociación
        </button>
        <button class="btn btn-secondary btn-sm" onclick="openEditAssociationModal(${a.id})">
          <i class="ti ti-edit"></i> Editar
        </button>
      </div>
    </div>

    <!-- KPIs de Liquidación de la Asociación -->
    <div class="stats-grid">
      <div class="stat-card blue">
        <span class="stat-label">Ventas a Clientes</span>
        <span class="stat-value">${UI.formatCurrency(s.total_purchases || 0)}</span>
        <span class="stat-sub">${s.total_orders || 0} compra(s) • ${s.active_clients || 0} activos</span>
      </div>
      <div class="stat-card blue" style="border-color:#93c5fd; background:#eff6ff;">
        <span class="stat-label" style="color:#1e40af;">Retribución a Asociación (${a.commission_pct}%)</span>
        <span class="stat-value" style="color:#1d4ed8;">${UI.formatCurrency(s.total_commission_amount || 0)}</span>
        <span class="stat-sub">Monto a liquidar a ${a.name}</span>
      </div>
      <div class="stat-card mint">
        <span class="stat-label">Neto Panadería</span>
        <span class="stat-value" style="color:#059669;">${UI.formatCurrency(s.net_bakery_amount || 0)}</span>
        <span class="stat-sub">Abonado: ${UI.formatCurrency(s.total_paid || 0)}</span>
      </div>
      <div class="stat-card ${(s.pending_balance || 0) > 0.01 ? 'red' : 'mint'}">
        <span class="stat-label">Saldo Pendiente Clientes</span>
        <span class="stat-value" style="color:${(s.pending_balance || 0) > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(s.pending_balance || 0)}</span>
        <span class="stat-sub">${s.clients_with_debt || 0} cliente(s) con saldo</span>
      </div>
    </div>

    <!-- Tabla 1: Resumen por Cliente de la Asociación -->
    <div style="background:#fff; border-radius:var(--radius-md); padding:14px; border:1px solid var(--cream-200); margin-bottom:14px;">
      <h4 style="font-size:14px; font-weight:700; color:var(--cream-800); margin:0 0 10px 0; display:flex; align-items:center; gap:6px;">
        <i class="ti ti-users" style="color:var(--primary-600);"></i> Clientes Pertenecientes a ${a.name} (${clients.length})
      </h4>
      <div style="overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; min-width:660px; font-size:13px;">
          <thead>
            <tr style="border-bottom:2px solid var(--cream-200); background:var(--cream-50); color:var(--cream-800); text-transform:uppercase; font-size:10px;">
              <th style="padding:8px; text-align:left;">Cliente</th>
              <th style="padding:8px; text-align:center;">Compras</th>
              <th style="padding:8px; text-align:right;">Total Comprado</th>
              <th style="padding:8px; text-align:right;">Abonado</th>
              <th style="padding:8px; text-align:right;">Debe</th>
              <th style="padding:8px; text-align:right;">Retribución</th>
              <th style="padding:8px; text-align:center;">Ver</th>
            </tr>
          </thead>
          <tbody>
            ${clientsRowsHtml}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Tabla 2: Detalle de Ventas por Fecha -->
    <div style="background:#fff; border-radius:var(--radius-md); padding:14px; border:1px solid var(--cream-200);">
      <h4 style="font-size:14px; font-weight:700; color:var(--cream-800); margin:0 0 10px 0; display:flex; align-items:center; gap:6px;">
        <i class="ti ti-calendar-dollar" style="color:var(--primary-600);"></i> Detalle de Ventas por Fecha (${orders.length})
      </h4>
      <div style="overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; min-width:640px; font-size:12px;">
          <thead>
            <tr style="border-bottom:2px solid var(--cream-200); background:var(--cream-50); color:var(--cream-800); text-transform:uppercase; font-size:10px;">
              <th style="padding:8px; text-align:left;">Fecha / Pedido</th>
              <th style="padding:8px; text-align:left;">Cliente</th>
              <th style="padding:8px; text-align:left;">Productos</th>
              <th style="padding:8px; text-align:right;">Total Venta</th>
              <th style="padding:8px; text-align:right;">Saldo</th>
              <th style="padding:8px; text-align:right;">Retribución</th>
            </tr>
          </thead>
          <tbody>
            ${ordersRowsHtml}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderCustomerStatusReport(data) {
  const container = document.getElementById('cust-status-report-container');
  if (!container || !data) return;

  // CASO A: ESTATUS DETALLADO DE UN CLIENTE ESPECÍFICO
  if (data.selected_customer) {
    const c = data.selected_customer;
    const orders = data.orders || [];
    const payments = data.payments || [];
    const unpaidDates = c.unpaid_dates || [];
    const isAssoc = c.client_type === 'ASOCIACION';
    const effPct = c.effective_commission_pct || 0;

    const assocBoxHtml = isAssoc ? `
      <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:var(--radius-md); padding:12px 14px; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
          <div style="font-weight:700; font-size:13px; color:#1e40af; display:flex; align-items:center; gap:6px;">
            <i class="ti ti-building-bank"></i> Liquidación de Retribución — ${c.association_name || 'Asociación'} (${effPct}%)
          </div>
          <button class="btn btn-secondary btn-sm" style="min-height:28px; padding:2px 10px; font-size:11px;" onclick="openEditCustomerModal(${c.id})">
            <i class="ti ti-edit"></i> Cambiar %
          </button>
        </div>
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:8px; font-size:12px;">
          <div style="background:#fff; border:1px solid #dbeafe; border-radius:var(--radius-sm); padding:8px 10px;">
            <div style="color:#64748b; font-size:10px; text-transform:uppercase; font-weight:700;">Ventas por Asociación</div>
            <div style="font-size:15px; font-weight:800; color:#0f172a;">${UI.formatCurrency(c.total_purchases)}</div>
          </div>
          <div style="background:#fff; border:1px solid #dbeafe; border-radius:var(--radius-sm); padding:8px 10px;">
            <div style="color:#1d4ed8; font-size:10px; text-transform:uppercase; font-weight:700;">Retribución Asociación (${effPct}%)</div>
            <div style="font-size:15px; font-weight:800; color:#1d4ed8;">${UI.formatCurrency(c.association_commission_amount || 0)}</div>
          </div>
          <div style="background:#fff; border:1px solid #dbeafe; border-radius:var(--radius-sm); padding:8px 10px;">
            <div style="color:#065f46; font-size:10px; text-transform:uppercase; font-weight:700;">Neto Panadería</div>
            <div style="font-size:15px; font-weight:800; color:#059669;">${UI.formatCurrency(c.net_bakery_amount || 0)}</div>
          </div>
        </div>
      </div>
    ` : '';

    const unpaidBannerHtml = unpaidDates.length > 0 ? `
      <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:var(--radius-md); padding:12px 14px; margin-bottom:14px;">
        <div style="font-weight:700; font-size:13px; color:#991b1b; display:flex; align-items:center; gap:6px; margin-bottom:8px;">
          <i class="ti ti-alert-circle"></i> Fechas con Saldo Pendiente (${unpaidDates.length} pedido${unpaidDates.length > 1 ? 's' : ''})
        </div>
        <div style="display:flex; flex-direction:column; gap:6px;">
          ${unpaidDates.map(u => `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; background:#fff; border:1px solid #fee2e2; border-radius:var(--radius-sm); padding:8px 10px; font-size:12px;">
              <div>
                <strong style="color:#991b1b;">📅 ${UI.formatDate(u.delivery_date)}</strong>
                <span style="color:var(--cream-600); margin-left:6px;">#${u.order_number}</span>
                <span style="color:var(--cream-700); margin-left:8px;">Total: ${UI.formatCurrency(u.total_amount)} • Pagado: ${UI.formatCurrency(u.total_paid)}</span>
              </div>
              <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-weight:800; color:#dc2626; font-size:13px;">Debe: ${UI.formatCurrency(u.balance)}</span>
                <button class="btn btn-primary btn-sm" style="min-height:28px; padding:2px 10px; font-size:11px;" onclick="openPaymentModal('${u.order_id}')">
                  <i class="ti ti-cash"></i> Abonar
                </button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    ` : `
      <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:var(--radius-md); padding:10px 14px; margin-bottom:14px; font-size:13px; color:#065f46; display:flex; align-items:center; gap:8px;">
        <i class="ti ti-circle-check" style="font-size:18px;"></i>
        <span><strong>Cliente al día:</strong> No presenta saldos pendientes en el período seleccionado.</span>
      </div>
    `;

    const ordersRowsHtml = orders.length > 0 ? orders.map(o => {
      const balance = Math.max(0, Math.round(((parseFloat(o.total_amount) || 0) - (parseFloat(o.total_paid) || 0)) * 100) / 100);
      const isCanceled = o.status === 'CANCELADO';
      const itemsText = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ') || 'Sin detalle';
      const paysText = (o.payments || []).length > 0
        ? (o.payments || []).map(p => `<div style="font-size:10px; color:var(--cream-600);">• ${UI.formatDate((p.payment_date || '').split(' ')[0])} (${p.payment_method}): ${UI.formatCurrency(p.amount)}</div>`).join('')
        : '<div style="font-size:10px; color:var(--cream-400);">Sin abonos</div>';

      return `
        <tr style="border-bottom:1px solid var(--cream-100); ${isCanceled ? 'opacity:0.55;' : ''}">
          <td style="padding:10px 8px; white-space:nowrap;">
            <div style="font-weight:700; color:var(--cream-900);">📅 ${UI.formatDate(o.delivery_date)}</div>
            <div style="font-size:11px; color:var(--cream-500);">${o.delivery_time || ''} • #${o.order_number}</div>
          </td>
          <td style="padding:10px 8px; font-size:12px; color:var(--cream-800); max-width:220px;">
            <div>${itemsText}</div>
            ${o.notes ? `<div style="font-size:10px; color:var(--cream-500); font-style:italic;">📝 ${o.notes}</div>` : ''}
          </td>
          <td style="padding:10px 6px; text-align:center;">
            ${UI.getStatusBadge(o.status)}
          </td>
          <td style="padding:10px 8px; text-align:right; font-weight:700; color:var(--cream-900);">
            ${UI.formatCurrency(o.total_amount)}
            ${isAssoc && !isCanceled ? `<div style="font-size:10px; color:#1d4ed8;">Asoc: ${UI.formatCurrency(o.order_commission || 0)}</div>` : ''}
          </td>
          <td style="padding:10px 8px; text-align:right;">
            <div style="font-weight:700; color:#059669;">${UI.formatCurrency(o.total_paid)}</div>
            ${paysText}
          </td>
          <td style="padding:10px 8px; text-align:right;">
            ${isCanceled
              ? '<span class="badge badge-neutral">Cancelado</span>'
              : (balance > 0.01
                ? `<span style="font-weight:800; color:#dc2626;">${UI.formatCurrency(balance)}</span>`
                : '<span class="badge badge-success">Pagado</span>')}
          </td>
          <td style="padding:10px 8px; text-align:center; white-space:nowrap;">
            <button class="btn btn-secondary btn-sm btn-icon" style="width:32px; min-height:32px;" title="Ver Recibo" onclick="openTicketModal('${o.id}')">
              <i class="ti ti-receipt"></i>
            </button>
            ${!isCanceled && balance > 0.01 ? `
              <button class="btn btn-primary btn-sm" style="min-height:32px; padding:2px 8px; font-size:11px;" onclick="openPaymentModal('${o.id}')">
                <i class="ti ti-cash"></i> Abonar
              </button>` : ''}
          </td>
        </tr>
      `;
    }).join('') : `
      <tr>
        <td colspan="7" style="text-align:center; padding:24px; color:var(--cream-500);">
          Este cliente no registra compras en el período seleccionado.
        </td>
      </tr>
    `;

    const paymentsSectionHtml = payments.length > 0 ? `
      <div style="background:#fff; border-radius:var(--radius-md); padding:14px; border:1px solid var(--cream-200); margin-top:14px;">
        <h4 style="font-size:14px; font-weight:700; color:var(--cream-800); margin:0 0 10px 0; display:flex; align-items:center; gap:6px;">
          <i class="ti ti-cash-banknote" style="color:var(--primary-600);"></i> Historial de Pagos y Abonos (${payments.length})
        </h4>
        <div style="overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; min-width:540px; font-size:12px;">
            <thead>
              <tr style="border-bottom:2px solid var(--cream-200); background:var(--cream-50); color:var(--cream-800); text-transform:uppercase; font-size:10px;">
                <th style="padding:8px; text-align:left;">Fecha de Pago</th>
                <th style="padding:8px; text-align:left;">Pedido (Fecha Compra)</th>
                <th style="padding:8px; text-align:center;">Método</th>
                <th style="padding:8px; text-align:left;">Referencia / Nota</th>
                <th style="padding:8px; text-align:right;">Monto Abonado</th>
              </tr>
            </thead>
            <tbody>
              ${payments.map(p => `
                <tr style="border-bottom:1px solid var(--cream-100);">
                  <td style="padding:8px; white-space:nowrap; font-weight:600;">${UI.formatDate((p.payment_date || '').split(' ')[0])}</td>
                  <td style="padding:8px;">#${p.order_number} <span style="color:var(--cream-500);">(${UI.formatDate(p.delivery_date)})</span></td>
                  <td style="padding:8px; text-align:center;"><span class="badge badge-neutral" style="font-size:10px;">${p.payment_method || 'EFECTIVO'}</span></td>
                  <td style="padding:8px; color:var(--cream-600);">${p.reference || p.notes || '—'}</td>
                  <td style="padding:8px; text-align:right; font-weight:700; color:#059669;">${UI.formatCurrency(p.amount)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : '';

    container.innerHTML = `
      <!-- Encabezado del Cliente -->
      <div style="background:#fff; border:1px solid var(--primary-200); border-radius:var(--radius-md); padding:14px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:17px; font-weight:800; color:var(--primary-950);">${c.name}</span>
            ${getClientTypeBadgeHtml(c)}
            ${c.pending_balance > 0.01
              ? `<span class="badge badge-danger">Debe: ${UI.formatCurrency(c.pending_balance)}</span>`
              : '<span class="badge badge-success">Al Día</span>'}
          </div>
          <div style="font-size:12px; color:var(--cream-600); margin-top:4px;">
            ${c.phone || 'Sin teléfono'} ${c.email ? '• ' + c.email : '• Sin correo'} ${c.address ? '• ' + c.address : ''}
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openCurrentStatementModal()">
            <i class="ti ti-file-type-pdf"></i> Estado de Cuenta / PDF / Enviar
          </button>
          <button class="btn btn-secondary btn-sm" onclick="viewCustomerOrders(${c.id})">
            <i class="ti ti-clipboard-list"></i> Ver en Pedidos
          </button>
          <button class="btn btn-secondary btn-sm" onclick="openNewOrderWithCustomer(${c.id})">
            <i class="ti ti-plus"></i> Nuevo Pedido
          </button>
        </div>
      </div>

      <!-- KPIs del Cliente en el período -->
      <div class="stats-grid">
        <div class="stat-card blue">
          <span class="stat-label">Compras Realizadas</span>
          <span class="stat-value">${c.total_orders}</span>
          <span class="stat-sub">En el período filtrado</span>
        </div>
        <div class="stat-card mint">
          <span class="stat-label">Total Comprado</span>
          <span class="stat-value">${UI.formatCurrency(c.total_purchases)}</span>
          <span class="stat-sub">Monto facturado</span>
        </div>
        <div class="stat-card mint">
          <span class="stat-label">Pagado / Abonado</span>
          <span class="stat-value" style="color:#059669;">${UI.formatCurrency(c.total_paid)}</span>
          <span class="stat-sub">Total recibido</span>
        </div>
        <div class="stat-card ${c.pending_balance > 0.01 ? 'red' : 'mint'}">
          <span class="stat-label">Saldo Pendiente (Debe)</span>
          <span class="stat-value" style="color:${c.pending_balance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(c.pending_balance)}</span>
          <span class="stat-sub">${c.unpaid_orders_count > 0 ? `De ${c.unpaid_orders_count} pedido(s)` : 'Sin deuda pendiente'}</span>
        </div>
      </div>

      ${assocBoxHtml}
      ${unpaidBannerHtml}

      <!-- Tabla de Compras por Fecha -->
      <div style="background:#fff; border-radius:var(--radius-md); padding:14px; border:1px solid var(--cream-200);">
        <h4 style="font-size:14px; font-weight:700; color:var(--cream-800); margin:0 0 10px 0; display:flex; align-items:center; gap:6px;">
          <i class="ti ti-calendar-dollar" style="color:var(--primary-600);"></i> Detalle de Compras por Fecha (${orders.length})
        </h4>
        <div style="overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; min-width:660px; font-size:13px;">
            <thead>
              <tr style="border-bottom:2px solid var(--cream-200); background:var(--cream-50); color:var(--cream-800); text-transform:uppercase; font-size:10px; letter-spacing:0.5px;">
                <th style="padding:8px; text-align:left;">Fecha / Pedido</th>
                <th style="padding:8px; text-align:left;">Productos Comprados</th>
                <th style="padding:8px; text-align:center;">Estado</th>
                <th style="padding:8px; text-align:right;">Total</th>
                <th style="padding:8px; text-align:right;">Pagado / Abonado</th>
                <th style="padding:8px; text-align:right;">Debe (Saldo)</th>
                <th style="padding:8px; text-align:center;">Acciones</th>
              </tr>
            </thead>
            <tbody>
              ${ordersRowsHtml}
            </tbody>
          </table>
        </div>
      </div>

      ${paymentsSectionHtml}
    `;
    return;
  }

  // CASO B: RESUMEN GENERAL DE TODOS LOS CLIENTES
  const summary = data.summary || {};
  const list = data.customers || [];
  const hasAssocSales = (summary.total_association_sales || 0) > 0 || (summary.association_customers_count || 0) > 0;

  const assocSummaryCardHtml = hasAssocSales ? `
    <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:var(--radius-md); padding:12px 14px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
      <div>
        <div style="font-weight:700; font-size:13px; color:#1e40af; display:flex; align-items:center; gap:6px;">
          <i class="ti ti-building-bank"></i> Resumen de Retribución a Asociación (${summary.association_customers_count || 0} cliente(s))
        </div>
        <div style="font-size:12px; color:#1e3a8a; margin-top:4px;">
          Ventas por Asociación: <strong>${UI.formatCurrency(summary.total_association_sales || 0)}</strong> •
          Retribución a pagar a Asociación: <strong style="color:#1d4ed8; font-size:14px;">${UI.formatCurrency(summary.total_association_commission || 0)}</strong> •
          Neto Panadería: <strong style="color:#059669;">${UI.formatCurrency((summary.total_association_sales || 0) - (summary.total_association_commission || 0))}</strong>
        </div>
      </div>
      <button class="btn btn-secondary btn-sm" onclick="openAssociationPctQuickConfig()" style="min-height:32px; font-size:12px;">
        <i class="ti ti-percentage"></i> % Defecto: ${summary.default_association_commission_pct || getDefaultAssociationPct()}%
      </button>
    </div>
  ` : '';

  const rowsHtml = list.length > 0 ? list.map(c => {
    const unpaid = c.unpaid_dates || [];
    const isAssoc = c.client_type === 'ASOCIACION';
    const datesHtml = unpaid.length > 0
      ? `<div style="display:flex; flex-wrap:wrap; gap:4px;">
          ${unpaid.slice(0, 4).map(u => `<span class="badge badge-danger" style="font-size:10px; text-transform:none;">📅 ${UI.formatDate(u.delivery_date)} (${UI.formatCurrency(u.balance)})</span>`).join('')}
          ${unpaid.length > 4 ? `<span style="font-size:10px; color:#991b1b; font-weight:700;">+${unpaid.length - 4} más</span>` : ''}
         </div>`
      : (c.order_dates && c.order_dates.length > 0
        ? `<div style="font-size:11px; color:var(--cream-600);">Última compra: ${UI.formatDate(c.order_dates[0])}${c.order_dates.length > 1 ? ` (+${c.order_dates.length - 1} fechas)` : ''}</div>`
        : '<span style="font-size:11px; color:var(--cream-400);">Sin compras en período</span>');

    return `
      <tr style="border-bottom:1px solid var(--cream-100); transition:background 0.15s;" onmouseover="this.style.background='var(--cream-50)'" onmouseout="this.style.background='transparent'">
        <td style="padding:10px 8px;">
          <div style="font-weight:700; color:var(--cream-900); display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span>${c.name}</span>
            ${getClientTypeBadgeHtml(c)}
          </div>
          <div style="font-size:11px; color:var(--cream-500); margin-top:2px;">${c.phone || 'Sin teléfono'}${c.email ? ' • ' + c.email : ''}</div>
        </td>
        <td style="padding:10px 8px; text-align:center;">
          <span class="badge badge-mint" style="font-size:11px;">${c.total_orders} compra(s)</span>
        </td>
        <td style="padding:10px 8px; text-align:right; font-weight:700; color:var(--cream-900);">
          ${UI.formatCurrency(c.total_purchases)}
          ${isAssoc && (c.association_commission_amount || 0) > 0 ? `<div style="font-size:10px; color:#1d4ed8;">Retrib. (${c.effective_commission_pct}%): ${UI.formatCurrency(c.association_commission_amount)}</div>` : ''}
        </td>
        <td style="padding:10px 8px; text-align:right; font-weight:700; color:#059669;">
          ${UI.formatCurrency(c.total_paid)}
        </td>
        <td style="padding:10px 8px; text-align:right;">
          ${c.pending_balance > 0.01
            ? `<strong style="color:#dc2626;">${UI.formatCurrency(c.pending_balance)}</strong>`
            : '<span class="badge badge-success">Al Día</span>'}
        </td>
        <td style="padding:10px 8px; max-width:220px;">
          ${datesHtml}
        </td>
        <td style="padding:10px 8px; text-align:center; white-space:nowrap;">
          <button class="btn btn-secondary btn-sm" style="min-height:32px; padding:4px 8px; font-size:11px;" title="Generar Estado de Cuenta PDF y enviar" onclick="openCustomerStatementById(${c.id}, true)">
            <i class="ti ti-file-type-pdf"></i> PDF
          </button>
          <button class="btn btn-primary btn-sm" style="min-height:32px; padding:4px 10px; font-size:11px;" onclick="selectCustomerInStatus(${c.id})">
            <i class="ti ti-eye"></i> Detalle
          </button>
        </td>
      </tr>
    `;
  }).join('') : `
    <tr>
      <td colspan="7" style="text-align:center; padding:24px; color:var(--cream-500);">
        No se encontraron clientes con el filtro seleccionado.
      </td>
    </tr>
  `;

  container.innerHTML = `
    <div class="stats-grid">
      <div class="stat-card blue">
        <span class="stat-label">Compras del Período</span>
        <span class="stat-value">${summary.total_orders || 0}</span>
        <span class="stat-sub">${summary.customers_with_orders || 0} cliente(s) activos</span>
      </div>
      <div class="stat-card mint">
        <span class="stat-label">Total Comprado</span>
        <span class="stat-value">${UI.formatCurrency(summary.total_purchases || 0)}</span>
        <span class="stat-sub">Facturación del período</span>
      </div>
      <div class="stat-card mint">
        <span class="stat-label">Total Pagado / Abonado</span>
        <span class="stat-value" style="color:#059669;">${UI.formatCurrency(summary.total_paid || 0)}</span>
        <span class="stat-sub">Cobrado en el período</span>
      </div>
      <div class="stat-card ${(summary.pending_balance || 0) > 0.01 ? 'red' : 'mint'}">
        <span class="stat-label">Saldo Pendiente Total</span>
        <span class="stat-value" style="color:${(summary.pending_balance || 0) > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(summary.pending_balance || 0)}</span>
        <span class="stat-sub">${summary.customers_with_debt || 0} cliente(s) con deuda</span>
      </div>
    </div>

    ${assocSummaryCardHtml}

    <div style="background:#fff; border-radius:var(--radius-md); padding:14px; border:1px solid var(--cream-200);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
        <div>
          <h4 style="font-size:14px; font-weight:700; color:var(--cream-800); margin:0; display:flex; align-items:center; gap:6px;">
            <i class="ti ti-users-group" style="color:var(--primary-600);"></i> Estatus General por Cliente
          </h4>
          <span style="font-size:11px; color:var(--cream-600);">Usa "PDF" o "Detalle" para generar y enviar el estado de cuenta de cada cliente</span>
        </div>
        <button class="btn btn-primary btn-sm" onclick="openCurrentStatementModal()">
          <i class="ti ti-file-type-pdf"></i> Exportar Resumen PDF
        </button>
      </div>
      <div style="overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; min-width:720px; font-size:13px;">
          <thead>
            <tr style="border-bottom:2px solid var(--cream-200); background:var(--cream-50); color:var(--cream-800); text-transform:uppercase; font-size:10px; letter-spacing:0.5px;">
              <th style="padding:8px; text-align:left;">Cliente / Clasificación</th>
              <th style="padding:8px; text-align:center;">Compras</th>
              <th style="padding:8px; text-align:right;">Total Comprado</th>
              <th style="padding:8px; text-align:right;">Pagado / Abonado</th>
              <th style="padding:8px; text-align:right;">Debe (Saldo)</th>
              <th style="padding:8px; text-align:left;">Fechas Pendientes / Compras</th>
              <th style="padding:8px; text-align:center;">Acciones</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function selectCustomerInStatus(customerId) {
  const sel = document.getElementById('cust-status-customer-select');
  const assocSel = document.getElementById('cust-status-association-filter');
  if (assocSel) assocSel.value = 'all';
  if (sel) sel.value = String(customerId);
  loadCustomerStatusReport();
}

// ==================== GENERACIÓN DE ESTADO DE CUENTA PDF, CORREO Y WHATSAPP ====================
async function openAssociationStatementById(assocId, useActivePeriod = false) {
  try {
    const params = useActivePeriod ? { ...activeCustomerStatusOptions } : { period: 'all' };
    const data = await API.getAssociationStatement(assocId, params);
    const periodLabel = useActivePeriod ? getActiveCustomerStatusPeriodLabel() : 'Histórico Total';
    if (!data || !data.association) {
      UI.showToast('No se encontró información de la asociación.', 'error');
      return;
    }
    openStatementModalWithContext({
      mode: 'association',
      association: data.association,
      summary: data.summary || {},
      clients: data.clients || [],
      orders: data.orders || [],
      periodLabel
    });
  } catch (err) {
    UI.showToast('Error generando estado de cuenta de asociación: ' + err.message, 'error');
  }
}

async function openCustomerStatementById(customerId, useActivePeriod = false) {
  try {
    const params = useActivePeriod ? { ...activeCustomerStatusOptions, customer_id: customerId } : { period: 'all', customer_id: customerId };
    const data = await API.getCustomerStatus(params);
    const periodLabel = useActivePeriod ? getActiveCustomerStatusPeriodLabel() : 'Histórico Total';
    if (!data || !data.selected_customer) {
      UI.showToast('No se encontró información del cliente.', 'error');
      return;
    }
    openStatementModalWithContext({
      mode: 'customer',
      customer: data.selected_customer,
      orders: data.orders || [],
      payments: data.payments || [],
      periodLabel
    });
  } catch (err) {
    UI.showToast('Error generando estado de cuenta: ' + err.message, 'error');
  }
}

function openCurrentStatementModal() {
  const periodLabel = getActiveCustomerStatusPeriodLabel();
  if (currentAssociationStatementData && currentAssociationStatementData.association) {
    openStatementModalWithContext({
      mode: 'association',
      association: currentAssociationStatementData.association,
      summary: currentAssociationStatementData.summary || {},
      clients: currentAssociationStatementData.clients || [],
      orders: currentAssociationStatementData.orders || [],
      periodLabel
    });
    return;
  }
  if (!currentCustomerStatusData) {
    UI.showToast('Carga primero el reporte de estatus.', 'warning');
    return;
  }
  if (currentCustomerStatusData.selected_customer) {
    openStatementModalWithContext({
      mode: 'customer',
      customer: currentCustomerStatusData.selected_customer,
      orders: currentCustomerStatusData.orders || [],
      payments: currentCustomerStatusData.payments || [],
      periodLabel
    });
  } else {
    const typeFilter = document.getElementById('cust-status-type-filter')?.value || 'all';
    openStatementModalWithContext({
      mode: 'summary',
      summary: currentCustomerStatusData.summary || {},
      customers: currentCustomerStatusData.customers || [],
      typeFilter,
      periodLabel
    });
  }
}

async function openStatementModalWithContext(ctx) {
  await UI.ensureLogoDataUrl();
  activeStatementContext = ctx;
  const titleEl = document.getElementById('modal-statement-title');
  if (titleEl) {
    if (ctx.mode === 'customer') {
      titleEl.innerHTML = `<i class="ti ti-file-type-pdf"></i> Estado de Cuenta — ${ctx.customer.name}`;
    } else if (ctx.mode === 'association') {
      titleEl.innerHTML = `<i class="ti ti-building-bank"></i> Estado de Cuenta Asociación — ${ctx.association.name}`;
    } else {
      titleEl.innerHTML = `<i class="ti ti-file-type-pdf"></i> Resumen de Cuentas & Asociación`;
    }
  }

  renderStatementDocument(ctx);

  const recInfo = document.getElementById('statement-recipient-info');
  if (recInfo) {
    if (ctx.mode === 'customer') {
      const c = ctx.customer;
      recInfo.innerHTML = `
        <span><strong>Destinatario (Cliente):</strong> ${c.name}</span>
        <span>📧 ${c.email ? `<strong>${c.email}</strong>` : '<span style="color:#b45309;">Sin correo registrado (se pedirá al enviar)</span>'}</span>
        <span>📱 ${c.phone ? `<strong>${c.phone}</strong>` : '<span style="color:#b45309;">Sin teléfono registrado (se pedirá al enviar)</span>'}</span>
      `;
    } else if (ctx.mode === 'association') {
      const a = ctx.association;
      recInfo.innerHTML = `
        <span><strong>Destinatario (Asociación):</strong> ${a.name}${a.contact_name ? ` (${a.contact_name})` : ''}</span>
        <span>📧 ${a.email ? `<strong>${a.email}</strong>` : '<span style="color:#b45309;">Sin correo registrado (se pedirá al enviar)</span>'}</span>
        <span>📱 ${a.phone ? `<strong>${a.phone}</strong>` : '<span style="color:#b45309;">Sin WhatsApp registrado (se pedirá al enviar)</span>'}</span>
      `;
    } else {
      recInfo.innerHTML = `
        <span><strong>Reporte General:</strong> ${ctx.customers.length} cliente(s) • Período: <strong>${ctx.periodLabel}</strong></span>
        <span>Puedes descargar el PDF o enviarlo por correo/WhatsApp ingresando el destinatario.</span>
      `;
    }
  }

  UI.openModal('modal-statement');
}

function renderStatementDocument(ctx) {
  const el = document.getElementById('statement-document-content');
  if (!el) return;

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  let bSub = s.bakery_subtitle || 'Panadería & Repostería Artesanal';
  if (!s.bakery_subtitle && bName.includes('—')) {
    const parts = bName.split('—');
    bName = parts[0].trim();
    bSub = parts[1].trim();
  }
  const bPhone = s.phone || '+506 8888-1234';
  const bAddress = s.address || '';
  const bFooter = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros!';
  const issuedDate = UI.formatDate(UI.getLocalToday());

  if (ctx.mode === 'customer') {
    const c = ctx.customer;
    const orders = ctx.orders || [];
    const payments = ctx.payments || [];
    const unpaid = c.unpaid_dates || [];
    const hasAssocOrders = orders.some(o => o.sale_type === 'ASOCIACION') || (c.association_commission_amount || 0) > 0 || (c.association_sales || 0) > 0;
    const isAssoc = c.client_type === 'ASOCIACION' || hasAssocOrders;
    const effPct = c.effective_commission_pct || 0;
    const assocSalesAmt = (c.association_sales !== undefined && c.association_sales !== null) ? c.association_sales : (c.client_type === 'ASOCIACION' ? c.total_purchases : 0);

    const assocBlock = (hasAssocOrders || c.client_type === 'ASOCIACION') ? `
      <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; padding:10px 12px; margin-bottom:14px;">
        <div style="font-size:11px; font-weight:800; color:#1e40af; text-transform:uppercase; margin-bottom:6px;">
          Retribución de Ventas por Asociación${c.association_name ? ` — ${c.association_name}` : ''}
        </div>
        <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:8px; font-size:12px;">
          <div><span style="color:#475569; font-size:10px; display:block;">Ventas por Asociación</span><strong>${UI.formatCurrency(assocSalesAmt)}</strong></div>
          <div><span style="color:#1d4ed8; font-size:10px; display:block;">Retribución Total</span><strong style="color:#1d4ed8;">${UI.formatCurrency(c.association_commission_amount || 0)}</strong></div>
          <div><span style="color:#065f46; font-size:10px; display:block;">Neto Panadería</span><strong style="color:#059669;">${UI.formatCurrency(c.net_bakery_amount || 0)}</strong></div>
        </div>
      </div>
    ` : '';

    const unpaidBlock = unpaid.length > 0 ? `
      <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:6px; padding:10px 12px; margin-bottom:14px;">
        <div style="font-size:11px; font-weight:800; color:#991b1b; text-transform:uppercase; margin-bottom:6px;">
          Fechas con Saldo Pendiente (${unpaid.length})
        </div>
        ${unpaid.map(u => `
          <div style="display:flex; justify-content:space-between; font-size:12px; padding:3px 0; border-bottom:1px dashed #fecaca;">
            <span><strong>${UI.formatDate(u.delivery_date)}</strong> — #${u.order_number} (Total: ${UI.formatCurrency(u.total_amount)} | Abonado: ${UI.formatCurrency(u.total_paid)})</span>
            <strong style="color:#dc2626;">Debe: ${UI.formatCurrency(u.balance)}</strong>
          </div>
        `).join('')}
      </div>
    ` : '';

    const ordersTableRows = orders.length > 0 ? orders.map(o => {
      const balance = Math.max(0, Math.round(((parseFloat(o.total_amount) || 0) - (parseFloat(o.total_paid) || 0)) * 100) / 100);
      const isCanceled = o.status === 'CANCELADO';
      const itemsStr = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ') || 'Pedido';
      const channelLabel = o.sale_type === 'ASOCIACION'
        ? `<div style="font-size:9.5px; color:#1d4ed8; font-weight:700;">🏢 ${o.association_name || 'Asociación'} (${o.effective_commission_pct || 0}%)</div>`
        : `<div style="font-size:9.5px; color:#64748b;">🛍️ Venta Directa</div>`;
      return `
        <tr style="border-bottom:1px solid #e2e8f0; ${isCanceled ? 'color:#94a3b8; text-decoration:line-through;' : ''}">
          <td style="padding:7px 6px; white-space:nowrap;"><strong>${UI.formatDate(o.delivery_date)}</strong><div style="font-size:10px; color:#64748b;">#${o.order_number}</div>${channelLabel}</td>
          <td style="padding:7px 6px; font-size:11px;">${itemsStr}</td>
          <td style="padding:7px 6px; text-align:right; font-weight:600;">${UI.formatCurrency(o.total_amount)}</td>
          <td style="padding:7px 6px; text-align:right; color:#059669; font-weight:600;">${UI.formatCurrency(o.total_paid)}</td>
          <td style="padding:7px 6px; text-align:right; font-weight:700; color:${!isCanceled && balance > 0.01 ? '#dc2626' : '#059669'};">${isCanceled ? 'Cancelado' : UI.formatCurrency(balance)}</td>
          ${isAssoc ? `<td style="padding:7px 6px; text-align:right; color:#1d4ed8; font-size:11px;">${isCanceled || o.sale_type !== 'ASOCIACION' ? '—' : UI.formatCurrency(o.order_commission || 0)}</td>` : ''}
        </tr>
      `;
    }).join('') : `<tr><td colspan="${isAssoc ? 6 : 5}" style="padding:14px; text-align:center; color:#64748b;">Sin compras en este período.</td></tr>`;

    const paysBlock = payments.length > 0 ? `
      <div style="margin-top:14px;">
        <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
          Detalle de Pagos y Abonos Recibidos
        </div>
        <table style="width:100%; border-collapse:collapse; font-size:11px;">
          <thead>
            <tr style="background:#f8fafc; border-bottom:1px solid #cbd5e1; color:#475569;">
              <th style="padding:6px; text-align:left;">Fecha Pago</th>
              <th style="padding:6px; text-align:left;">Pedido</th>
              <th style="padding:6px; text-align:left;">Método / Ref.</th>
              <th style="padding:6px; text-align:right;">Monto</th>
            </tr>
          </thead>
          <tbody>
            ${payments.map(p => `
              <tr style="border-bottom:1px solid #f1f5f9;">
                <td style="padding:5px 6px;">${UI.formatDate((p.payment_date || '').split(' ')[0])}</td>
                <td style="padding:5px 6px;">#${p.order_number} (${UI.formatDate(p.delivery_date)})</td>
                <td style="padding:5px 6px;">${p.payment_method || 'EFECTIVO'}${p.reference ? ' • ' + p.reference : ''}</td>
                <td style="padding:5px 6px; text-align:right; font-weight:700; color:#059669;">${UI.formatCurrency(p.amount)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : '';

    el.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; border-bottom:2px solid #0d9488; padding-bottom:12px; margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:12px;">
          ${UI.getLogoImgHtml(60, 'border-radius:14px;')}
          <div>
            <div style="font-size:20px; font-weight:800; color:#0f766e;">${bName.toUpperCase()}</div>
            <div style="font-size:12px; color:#475569;">${bSub}</div>
            <div style="font-size:11px; color:#64748b; margin-top:2px;">Tel: ${bPhone}${bAddress ? ' • ' + bAddress : ''}</div>
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:14px; font-weight:800; color:#0f172a; letter-spacing:0.5px;">ESTADO DE CUENTA</div>
          <div style="font-size:11px; color:#475569; margin-top:2px;"><strong>Período:</strong> ${ctx.periodLabel}</div>
          <div style="font-size:11px; color:#64748b;"><strong>Emitido:</strong> ${issuedDate}</div>
        </div>
      </div>

      <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px 12px; margin-bottom:14px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px;">
        <div>
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Cliente</div>
          <div style="font-size:15px; font-weight:800; color:#0f172a;">${c.name}</div>
          <div style="font-size:11px; color:#475569;">${c.phone || 'Sin teléfono'}${c.email ? ' • ' + c.email : ''}${c.address ? ' • ' + c.address : ''}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Clasificación</div>
          <div style="font-size:12px; font-weight:700; color:${isAssoc ? '#1d4ed8' : '#334155'};">
            ${isAssoc ? `Asociación: ${c.association_name || 'Asociación'} (${effPct}%)` : 'Venta Directa'}
          </div>
          <div style="font-size:11px; font-weight:700; color:${c.pending_balance > 0.01 ? '#dc2626' : '#059669'}; margin-top:2px;">
            ${c.pending_balance > 0.01 ? 'CON SALDO PENDIENTE' : 'CUENTA AL DÍA'}
          </div>
        </div>
      </div>

      <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
        <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Compras</div>
          <div style="font-size:16px; font-weight:800; color:#0f172a;">${c.total_orders}</div>
        </div>
        <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Total Comprado</div>
          <div style="font-size:16px; font-weight:800; color:#0f172a;">${UI.formatCurrency(c.total_purchases)}</div>
        </div>
        <div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#065f46; text-transform:uppercase; font-weight:700;">Pagado / Abonado</div>
          <div style="font-size:16px; font-weight:800; color:#059669;">${UI.formatCurrency(c.total_paid)}</div>
        </div>
        <div style="border:1px solid ${c.pending_balance > 0.01 ? '#fecaca' : '#a7f3d0'}; background:${c.pending_balance > 0.01 ? '#fef2f2' : '#ecfdf5'}; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:${c.pending_balance > 0.01 ? '#991b1b' : '#065f46'}; text-transform:uppercase; font-weight:700;">Saldo Pendiente</div>
          <div style="font-size:16px; font-weight:800; color:${c.pending_balance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(c.pending_balance)}</div>
        </div>
      </div>

      ${assocBlock}
      ${unpaidBlock}

      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Detalle de Compras por Fecha
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:11px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:7px 6px; text-align:left;">Fecha / Pedido</th>
            <th style="padding:7px 6px; text-align:left;">Productos</th>
            <th style="padding:7px 6px; text-align:right;">Total</th>
            <th style="padding:7px 6px; text-align:right;">Abonado</th>
            <th style="padding:7px 6px; text-align:right;">Saldo</th>
            ${isAssoc ? `<th style="padding:7px 6px; text-align:right;">Retrib. (${effPct}%)</th>` : ''}
          </tr>
        </thead>
        <tbody>
          ${ordersTableRows}
        </tbody>
      </table>

      ${paysBlock}

      <div style="margin-top:18px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
        <div>${bFooter}</div>
        <div style="font-size:10px; margin-top:3px;">Documento generado por ${bName} el ${issuedDate}</div>
      </div>
    `;
    return;
  }

  // MODO ESTADO DE CUENTA DE UNA ASOCIACIÓN ESPECÍFICA
  if (ctx.mode === 'association') {
    const a = ctx.association;
    const sum = ctx.summary || {};
    const clients = ctx.clients || [];
    const orders = ctx.orders || [];

    const clientsTableRows = clients.length > 0 ? clients.map(c => `
      <tr style="border-bottom:1px solid #e2e8f0;">
        <td style="padding:6px;"><strong>${c.name}</strong>${c.phone ? `<div style="font-size:10px; color:#64748b;">${c.phone}</div>` : ''}</td>
        <td style="padding:6px; text-align:center;">${c.total_orders}</td>
        <td style="padding:6px; text-align:right; font-weight:600;">${UI.formatCurrency(c.total_purchases)}</td>
        <td style="padding:6px; text-align:right; color:#059669;">${UI.formatCurrency(c.total_paid)}</td>
        <td style="padding:6px; text-align:right; font-weight:700; color:${c.pending_balance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(c.pending_balance)}</td>
        <td style="padding:6px; text-align:right; font-weight:700; color:#1d4ed8;">${UI.formatCurrency(c.association_commission_amount)} (${c.effective_commission_pct}%)</td>
      </tr>
    `).join('') : `<tr><td colspan="6" style="padding:12px; text-align:center; color:#64748b;">Sin clientes asignados en este período.</td></tr>`;

    const ordersTableRows = orders.length > 0 ? orders.map(o => {
      const isCanceled = o.status === 'CANCELADO';
      const bal = Math.max(0, Math.round(((parseFloat(o.total_amount) || 0) - (parseFloat(o.total_paid) || 0)) * 100) / 100);
      const itemsStr = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ') || 'Pedido';
      return `
        <tr style="border-bottom:1px solid #f1f5f9; ${isCanceled ? 'color:#94a3b8; text-decoration:line-through;' : ''}">
          <td style="padding:6px; white-space:nowrap;"><strong>${UI.formatDate(o.delivery_date)}</strong><div style="font-size:9px; color:#64748b;">#${o.order_number}</div></td>
          <td style="padding:6px; font-weight:600;">${o.customer_name}</td>
          <td style="padding:6px; font-size:10px;">${itemsStr}</td>
          <td style="padding:6px; text-align:right; font-weight:600;">${UI.formatCurrency(o.total_amount)}</td>
          <td style="padding:6px; text-align:right; font-weight:700; color:${!isCanceled && bal > 0.01 ? '#dc2626' : '#059669'};">${isCanceled ? 'Cancelado' : UI.formatCurrency(bal)}</td>
          <td style="padding:6px; text-align:right; font-weight:700; color:#1d4ed8;">${isCanceled ? '—' : UI.formatCurrency(o.order_commission || 0)}</td>
        </tr>
      `;
    }).join('') : `<tr><td colspan="6" style="padding:12px; text-align:center; color:#64748b;">Sin ventas registradas en este período.</td></tr>`;

    el.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; border-bottom:2px solid #0d9488; padding-bottom:12px; margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:12px;">
          ${UI.getLogoImgHtml(60, 'border-radius:14px;')}
          <div>
            <div style="font-size:20px; font-weight:800; color:#0f766e;">${bName.toUpperCase()}</div>
            <div style="font-size:12px; color:#475569;">${bSub}</div>
            <div style="font-size:11px; color:#64748b; margin-top:2px;">Tel: ${bPhone}${bAddress ? ' • ' + bAddress : ''}</div>
          </div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:13px; font-weight:800; color:#1e3a8a;">ESTADO DE CUENTA — ASOCIACIÓN</div>
          <div style="font-size:11px; color:#475569; margin-top:2px;"><strong>Período:</strong> ${ctx.periodLabel}</div>
          <div style="font-size:11px; color:#64748b;"><strong>Emitido:</strong> ${issuedDate}</div>
        </div>
      </div>

      <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; padding:10px 12px; margin-bottom:14px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px;">
        <div>
          <div style="font-size:10px; color:#1e40af; text-transform:uppercase; font-weight:700;">Asociación</div>
          <div style="font-size:16px; font-weight:800; color:#1e3a8a;">${a.name}</div>
          <div style="font-size:11px; color:#1e40af;">${a.contact_name ? `Contacto: ${a.contact_name} • ` : ''}${a.phone || 'Sin teléfono'}${a.email ? ' • ' + a.email : ''}</div>
        </div>
        <div style="text-align:right;">
          <div style="font-size:10px; color:#1e40af; text-transform:uppercase; font-weight:700;">Retribución Acordada</div>
          <div style="font-size:18px; font-weight:800; color:#1d4ed8;">${a.commission_pct}%</div>
          <div style="font-size:10px; color:#475569;">${sum.total_clients || 0} cliente(s) asociados</div>
        </div>
      </div>

      <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
        <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Ventas Totales</div>
          <div style="font-size:15px; font-weight:800; color:#0f172a;">${UI.formatCurrency(sum.total_purchases || 0)}</div>
          <div style="font-size:9px; color:#64748b;">${sum.total_orders || 0} pedido(s)</div>
        </div>
        <div style="border:1px solid #93c5fd; background:#eff6ff; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#1e40af; text-transform:uppercase; font-weight:700;">Retribución (${a.commission_pct}%)</div>
          <div style="font-size:15px; font-weight:800; color:#1d4ed8;">${UI.formatCurrency(sum.total_commission_amount || 0)}</div>
          <div style="font-size:9px; color:#1e40af;">A favor de Asociación</div>
        </div>
        <div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:#065f46; text-transform:uppercase; font-weight:700;">Neto Panadería</div>
          <div style="font-size:15px; font-weight:800; color:#059669;">${UI.formatCurrency(sum.net_bakery_amount || 0)}</div>
          <div style="font-size:9px; color:#065f46;">Abonado: ${UI.formatCurrency(sum.total_paid || 0)}</div>
        </div>
        <div style="border:1px solid ${(sum.pending_balance || 0) > 0.01 ? '#fecaca' : '#a7f3d0'}; background:${(sum.pending_balance || 0) > 0.01 ? '#fef2f2' : '#ecfdf5'}; border-radius:6px; padding:8px;">
          <div style="font-size:10px; color:${(sum.pending_balance || 0) > 0.01 ? '#991b1b' : '#065f46'}; text-transform:uppercase; font-weight:700;">Saldo Clientes</div>
          <div style="font-size:15px; font-weight:800; color:${(sum.pending_balance || 0) > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(sum.pending_balance || 0)}</div>
          <div style="font-size:9px; color:#64748b;">${sum.clients_with_debt || 0} con saldo</div>
        </div>
      </div>

      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Resumen por Cliente de la Asociación (${clients.length})
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:6px; text-align:left;">Cliente</th>
            <th style="padding:6px; text-align:center;">Compras</th>
            <th style="padding:6px; text-align:right;">Total Comprado</th>
            <th style="padding:6px; text-align:right;">Abonado</th>
            <th style="padding:6px; text-align:right;">Saldo</th>
            <th style="padding:6px; text-align:right;">Retribución</th>
          </tr>
        </thead>
        <tbody>${clientsTableRows}</tbody>
      </table>

      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Detalle de Ventas por Fecha (${orders.length})
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:10px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:6px; text-align:left;">Fecha / Pedido</th>
            <th style="padding:6px; text-align:left;">Cliente</th>
            <th style="padding:6px; text-align:left;">Productos</th>
            <th style="padding:6px; text-align:right;">Total</th>
            <th style="padding:6px; text-align:right;">Saldo</th>
            <th style="padding:6px; text-align:right;">Retribución</th>
          </tr>
        </thead>
        <tbody>${ordersTableRows}</tbody>
      </table>

      <div style="margin-top:18px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
        <div>${bFooter}</div>
        <div style="font-size:10px; margin-top:3px;">Liquidación generada por ${bName} el ${issuedDate}</div>
      </div>
    `;
    return;
  }

  // MODO RESUMEN GENERAL / LIQUIDACIÓN DE ASOCIACIÓN
  const summary = ctx.summary || {};
  const list = ctx.customers || [];
  const titleLabel = ctx.typeFilter === 'ASOCIACION'
    ? 'LIQUIDACIÓN & ESTADO DE CUENTAS — ASOCIACIÓN'
    : (ctx.typeFilter === 'VENTA_DIRECTA' ? 'RESUMEN DE CUENTAS — VENTA DIRECTA' : 'RESUMEN GENERAL DE ESTADOS DE CUENTA');

  el.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; border-bottom:2px solid #0d9488; padding-bottom:12px; margin-bottom:14px;">
      <div style="display:flex; align-items:center; gap:12px;">
        ${UI.getLogoImgHtml(60, 'border-radius:14px;')}
        <div>
          <div style="font-size:20px; font-weight:800; color:#0f766e;">${bName.toUpperCase()}</div>
          <div style="font-size:12px; color:#475569;">${bSub}</div>
          <div style="font-size:11px; color:#64748b; margin-top:2px;">Tel: ${bPhone}${bAddress ? ' • ' + bAddress : ''}</div>
        </div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:13px; font-weight:800; color:#0f172a;">${titleLabel}</div>
        <div style="font-size:11px; color:#475569; margin-top:2px;"><strong>Período:</strong> ${ctx.periodLabel}</div>
        <div style="font-size:11px; color:#64748b;"><strong>Emitido:</strong> ${issuedDate}</div>
      </div>
    </div>

    <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
      <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Compras</div>
        <div style="font-size:16px; font-weight:800;">${summary.total_orders || 0}</div>
      </div>
      <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Total Comprado</div>
        <div style="font-size:16px; font-weight:800;">${UI.formatCurrency(summary.total_purchases || 0)}</div>
      </div>
      <div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#065f46; text-transform:uppercase; font-weight:700;">Total Abonado</div>
        <div style="font-size:16px; font-weight:800; color:#059669;">${UI.formatCurrency(summary.total_paid || 0)}</div>
      </div>
      <div style="border:1px solid #fecaca; background:#fef2f2; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#991b1b; text-transform:uppercase; font-weight:700;">Saldo Pendiente</div>
        <div style="font-size:16px; font-weight:800; color:#dc2626;">${UI.formatCurrency(summary.pending_balance || 0)}</div>
      </div>
    </div>

    ${(summary.total_association_sales || 0) > 0 ? `
      <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; padding:10px 12px; margin-bottom:14px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px;">
        <div><strong style="color:#1e40af;">Ventas por Asociación:</strong> ${UI.formatCurrency(summary.total_association_sales || 0)}</div>
        <div><strong style="color:#1d4ed8;">Total Retribución a Asociación:</strong> ${UI.formatCurrency(summary.total_association_commission || 0)}</div>
        <div><strong style="color:#059669;">Neto Panadería:</strong> ${UI.formatCurrency((summary.total_association_sales || 0) - (summary.total_association_commission || 0))}</div>
      </div>
    ` : ''}

    <table style="width:100%; border-collapse:collapse; font-size:11px;">
      <thead>
        <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
          <th style="padding:7px 6px; text-align:left;">Cliente</th>
          <th style="padding:7px 6px; text-align:left;">Clasificación</th>
          <th style="padding:7px 6px; text-align:center;">Compras</th>
          <th style="padding:7px 6px; text-align:right;">Total</th>
          <th style="padding:7px 6px; text-align:right;">Abonado</th>
          <th style="padding:7px 6px; text-align:right;">Saldo</th>
          <th style="padding:7px 6px; text-align:right;">Retrib. Asoc.</th>
        </tr>
      </thead>
      <tbody>
        ${list.map(c => `
          <tr style="border-bottom:1px solid #e2e8f0;">
            <td style="padding:6px;"><strong>${c.name}</strong></td>
            <td style="padding:6px;">${c.client_type === 'ASOCIACION' ? `${c.association_name || 'Asociación'} (${c.effective_commission_pct}%)` : 'Venta Directa'}</td>
            <td style="padding:6px; text-align:center;">${c.total_orders}</td>
            <td style="padding:6px; text-align:right; font-weight:600;">${UI.formatCurrency(c.total_purchases)}</td>
            <td style="padding:6px; text-align:right; color:#059669;">${UI.formatCurrency(c.total_paid)}</td>
            <td style="padding:6px; text-align:right; font-weight:700; color:${c.pending_balance > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(c.pending_balance)}</td>
            <td style="padding:6px; text-align:right; color:#1d4ed8;">${c.association_commission_amount > 0 ? UI.formatCurrency(c.association_commission_amount) : '—'}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>

    <div style="margin-top:18px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
      <div>${bFooter}</div>
      <div style="font-size:10px; margin-top:3px;">Documento generado por ${bName} el ${issuedDate}</div>
    </div>
  `;
}

function buildStatementPlainText(ctx) {
  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();
  const bFooter = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros!';

  if (ctx.mode === 'customer') {
    const c = ctx.customer;
    const isAssoc = c.client_type === 'ASOCIACION';
    const unpaid = c.unpaid_dates || [];
    const orders = ctx.orders || [];

    const unpaidLines = unpaid.length > 0
      ? `\nFECHAS CON SALDO PENDIENTE:\n` + unpaid.map(u => `  • ${UI.formatDate(u.delivery_date)} (#${u.order_number}): Total ${UI.formatCurrency(u.total_amount)} | Abonado ${UI.formatCurrency(u.total_paid)} | Debe ${UI.formatCurrency(u.balance)}`).join('\n')
      : `\nEstado: Cuenta al día (sin saldos pendientes).`;

    const ordersLines = orders.length > 0
      ? `\nDETALLE DE COMPRAS (${orders.length}):\n` + orders.map(o => {
          const itemsStr = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ');
          const bal = Math.max(0, Math.round(((parseFloat(o.total_amount) || 0) - (parseFloat(o.total_paid) || 0)) * 100) / 100);
          return `  • ${UI.formatDate(o.delivery_date)} (#${o.order_number}): ${itemsStr} — Total: ${UI.formatCurrency(o.total_amount)} | Abonado: ${UI.formatCurrency(o.total_paid)} | Saldo: ${UI.formatCurrency(bal)}`;
        }).join('\n')
      : '';

    const assocLines = isAssoc
      ? `\nClasificación: Asociación (${c.association_name || 'Asociación'} — ${c.effective_commission_pct}%)\nRetribución Asociación: ${UI.formatCurrency(c.association_commission_amount || 0)}\nNeto Panadería: ${UI.formatCurrency(c.net_bakery_amount || 0)}`
      : `\nClasificación: Venta Directa`;

    return `ESTADO DE CUENTA — ${bName.toUpperCase()}
Período: ${ctx.periodLabel}
Cliente: ${c.name}${assocLines}
--------------------------------------------------
Compras realizadas: ${c.total_orders}
Total comprado: ${UI.formatCurrency(c.total_purchases)}
Pagado / Abonado: ${UI.formatCurrency(c.total_paid)}
SALDO PENDIENTE: ${UI.formatCurrency(c.pending_balance)}
--------------------------------------------------${unpaidLines}${ordersLines}

${bFooter}`;
  }

  if (ctx.mode === 'association') {
    const a = ctx.association;
    const sum = ctx.summary || {};
    const clients = ctx.clients || [];
    const clientsLines = clients.filter(c => c.total_orders > 0).map(c =>
      `  • ${c.name}: ${c.total_orders} compra(s) | Ventas ${UI.formatCurrency(c.total_purchases)} | Saldo ${UI.formatCurrency(c.pending_balance)} | Retrib. (${c.effective_commission_pct}%): ${UI.formatCurrency(c.association_commission_amount)}`
    ).join('\n');

    return `ESTADO DE CUENTA Y LIQUIDACIÓN — ASOCIACIÓN
${bName.toUpperCase()}
Asociación: ${a.name}${a.contact_name ? ` (${a.contact_name})` : ''}
Período: ${ctx.periodLabel}
Retribución acordada: ${a.commission_pct}%
--------------------------------------------------
Compras de clientes: ${sum.total_orders || 0} (${sum.active_clients || 0} clientes activos)
Ventas totales: ${UI.formatCurrency(sum.total_purchases || 0)}
RETRIBUCIÓN A ASOCIACIÓN (${a.commission_pct}%): ${UI.formatCurrency(sum.total_commission_amount || 0)}
Neto Panadería: ${UI.formatCurrency(sum.net_bakery_amount || 0)}
Abonado por clientes: ${UI.formatCurrency(sum.total_paid || 0)}
Saldo pendiente clientes: ${UI.formatCurrency(sum.pending_balance || 0)}
--------------------------------------------------${clientsLines ? `\nDETALLE POR CLIENTE:\n${clientsLines}` : '\nSin compras registradas en este período.'}

${bFooter}`;
  }

  const sum = ctx.summary || {};
  return `RESUMEN DE ESTADOS DE CUENTA — ${bName.toUpperCase()}
Período: ${ctx.periodLabel}
Clientes incluidos: ${(ctx.customers || []).length}
Total compras: ${sum.total_orders || 0}
Total comprado: ${UI.formatCurrency(sum.total_purchases || 0)}
Total abonado: ${UI.formatCurrency(sum.total_paid || 0)}
Saldo pendiente total: ${UI.formatCurrency(sum.pending_balance || 0)}${(sum.total_association_commission || 0) > 0 ? `\nVentas por Asociación: ${UI.formatCurrency(sum.total_association_sales || 0)}\nRetribución a Asociación: ${UI.formatCurrency(sum.total_association_commission || 0)}` : ''}

${bFooter}`;
}

async function generateStatementPDF() {
  await UI.ensureLogoDataUrl();
  const ctx = activeStatementContext;
  const contentEl = document.getElementById('statement-document-content');
  if (!ctx || !contentEl) return null;
  if (typeof html2canvas === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) {
    return null;
  }

  const canvas = await html2canvas(contentEl, {
    scale: 2,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false
  });

  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF('p', 'mm', 'letter');
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const usableWidth = pageWidth - margin * 2;
  const usableHeight = pageHeight - margin * 2;

  const imgWidth = usableWidth;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;
  const imgData = canvas.toDataURL('image/jpeg', 0.88);

  let heightLeft = imgHeight;
  let position = margin;

  pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
  heightLeft -= usableHeight;

  while (heightLeft > 1) {
    position = heightLeft - imgHeight + margin;
    pdf.addPage();
    pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
    heightLeft -= usableHeight;
  }

  const rawName = ctx.mode === 'customer'
    ? (ctx.customer.name || 'Cliente')
    : (ctx.mode === 'association' ? `Asociacion-${ctx.association.name || 'Asociacion'}` : 'Resumen-Cuentas');
  const safeName = rawName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const todayStr = UI.getLocalToday();
  const fileName = `Estado-Cuenta-${safeName}-${todayStr}.pdf`;
  const blob = pdf.output('blob');
  const dataUri = pdf.output('datauristring');
  const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;

  return { pdf, blob, fileName, dataUri, base64 };
}

async function downloadStatementPDF() {
  const btn = document.getElementById('btn-download-statement-pdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando PDF...';
  }
  try {
    const result = await generateStatementPDF();
    if (!result) {
      UI.showToast('Abriendo vista de impresión para guardar como PDF...', 'info');
      printStatement();
      return;
    }
    result.pdf.save(result.fileName);
    UI.showToast(`¡PDF descargado: ${result.fileName}!`, 'success');
  } catch (err) {
    console.error('Error generando PDF:', err);
    UI.showToast('Error al generar PDF: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function printStatement() {
  await UI.ensureLogoDataUrl();
  const contentEl = document.getElementById('statement-document-content');
  if (!contentEl) return;
  const win = window.open('', '_blank', 'width=850,height=900');
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <title>Estado de Cuenta</title>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Outfit', sans-serif; margin: 20px; color: #0f172a; background: #fff; }
        @media print { body { margin: 0; } }
      </style>
    </head>
    <body>${contentEl.innerHTML}</body>
    </html>
  `);
  win.document.close();
  win.focus();
  setTimeout(() => { win.print(); }, 350);
}

async function shareStatementEmail() {
  const ctx = activeStatementContext;
  if (!ctx) return;

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();

  let email = ctx.mode === 'customer'
    ? (ctx.customer.email || '')
    : (ctx.mode === 'association' ? (ctx.association.email || '') : '');
  if (!email) {
    email = prompt('Introduce el correo electrónico del destinatario para enviar el estado de cuenta:', '') || '';
    if (!email.trim()) return;
  }

  const recipientName = ctx.mode === 'customer'
    ? ctx.customer.name
    : (ctx.mode === 'association' ? ctx.association.name : 'Asociación / Administración');
  const subject = ctx.mode === 'customer'
    ? `Estado de Cuenta (${ctx.periodLabel}) — ${ctx.customer.name} — ${bName}`
    : (ctx.mode === 'association'
      ? `Estado de Cuenta y Liquidación (${ctx.periodLabel}) — ${ctx.association.name} — ${bName}`
      : `Resumen de Cuentas (${ctx.periodLabel}) — ${bName}`);
  const plainText = buildStatementPlainText(ctx);

  const btn = document.getElementById('btn-share-statement-email');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando PDF...';
  }

  try {
    const pdfRes = await generateStatementPDF();
    const c = ctx.mode === 'customer' ? ctx.customer : null;
    await sendDocumentEmailWithAttachment({
      to: email.trim(),
      recipientName,
      subject,
      plainText,
      pdfRes,
      docLabel: `Estado de Cuenta (${ctx.periodLabel})`,
      btn,
      extraEmailJsParams: {
        order_number: `ESTADO-CUENTA (${ctx.periodLabel})`,
        delivery_date: ctx.periodLabel,
        total_amount: UI.formatCurrency(c ? c.total_purchases : (ctx.summary?.total_purchases || 0)),
        total_paid: UI.formatCurrency(c ? c.total_paid : (ctx.summary?.total_paid || 0)),
        pending_balance: UI.formatCurrency(c ? c.pending_balance : (ctx.summary?.pending_balance || 0))
      }
    });
  } catch (err) {
    console.error('Error enviando estado de cuenta con PDF:', err);
    UI.showToast('Error al preparar el envío por correo: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function shareStatementWhatsApp() {
  const ctx = activeStatementContext;
  if (!ctx) return;

  let phone = ctx.mode === 'customer'
    ? (ctx.customer.phone || '')
    : (ctx.mode === 'association' ? (ctx.association.phone || '') : '');
  if (!phone) {
    phone = prompt('Introduce el número de WhatsApp del destinatario (ej: +506 8888-0000):', '') || '';
    if (!phone.trim()) return;
  }

  const cleanPhone = phone.replace(/[^0-9]/g, '');
  if (!cleanPhone) {
    UI.showToast('Número de teléfono inválido para WhatsApp.', 'warning');
    return;
  }

  const plainText = buildStatementPlainText(ctx);
  const btn = document.getElementById('btn-share-statement-whatsapp');
  const origHtml = btn ? btn.innerHTML : '';

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Preparando PDF...';
  }

  try {
    const pdfRes = await generateStatementPDF();
    if (pdfRes) {
      const pdfFile = new File([pdfRes.blob], pdfRes.fileName, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
          await navigator.share({
            files: [pdfFile],
            title: pdfRes.fileName,
            text: plainText
          });
          UI.showToast('¡Estado de cuenta PDF compartido!', 'success');
          return;
        } catch (shareErr) {
          if (shareErr.name === 'AbortError') return;
        }
      }
      // En PC / Escritorio: descargar PDF automáticamente para arrastrar al chat de WhatsApp
      pdfRes.pdf.save(pdfRes.fileName);
      UI.showToast(`PDF descargado (${pdfRes.fileName}). Adjúntalo en el chat de WhatsApp que se abrió.`, 'success', 6000);
    }
  } catch (e) {
    console.warn('No se pudo preparar PDF para WhatsApp:', e);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(plainText)}`, '_blank');
}

function renderCustomersList() {
  const container = document.getElementById('customers-list-container');
  if (!container) return;
  const search = (document.getElementById('customers-search-input')?.value || '').toLowerCase();

  let list = AppState.customers || [];
  if (activeCustomersDirectoryType && activeCustomersDirectoryType !== 'ALL') {
    list = list.filter(c => (c.client_type || 'VENTA_DIRECTA') === activeCustomersDirectoryType);
  }
  if (search) {
    list = list.filter(c =>
      (c.name || '').toLowerCase().includes(search) ||
      (c.phone && c.phone.includes(search)) ||
      (c.association_name && c.association_name.toLowerCase().includes(search))
    );
  }

  if (list.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:30px; color:var(--cream-500);">No hay clientes registrados con ese filtro.</div>';
    return;
  }

  container.innerHTML = list.map(c => {
    const cleanPhone = c.phone ? c.phone.replace(/[^0-9]/g, '') : '';
    const whatsappLink = cleanPhone ? `https://wa.me/${cleanPhone}` : null;
    const isAssoc = (c.client_type || 'VENTA_DIRECTA') === 'ASOCIACION';

    return `
      <div class="item-card">
        <div class="item-card-top">
          <div>
            <div class="item-card-title" style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <span>${c.name}</span>
              ${getClientTypeBadgeHtml(c)}
            </div>
            <div class="item-card-meta">${c.phone || 'Sin teléfono'} ${c.email ? '• ' + c.email : ''} • ${c.address || 'Sin dirección registrada'}</div>
          </div>
          ${(c.pending_balance || 0) > 0.01
            ? `<span class="badge badge-danger">Debe: ${UI.formatCurrency(c.pending_balance)}</span>` 
            : '<span class="badge badge-success">Al Día</span>'}
        </div>
        <div class="item-card-details">
          <div class="detail-pill">Compras: <strong>${c.total_orders || 0}</strong></div>
          <div class="detail-pill">Total Comprado: <strong>${UI.formatCurrency(c.total_purchases || 0)}</strong></div>
          <div class="detail-pill">Abonado: <strong style="color:#059669;">${UI.formatCurrency(c.total_paid || 0)}</strong></div>
          ${isAssoc ? `<div class="detail-pill" style="background:#eff6ff; border-color:#bfdbfe;">Retrib. Asoc. (${c.effective_commission_pct || getDefaultAssociationPct()}%): <strong style="color:#1d4ed8;">${UI.formatCurrency(c.association_commission_amount || 0)}</strong></div>` : ''}
        </div>
        ${c.notes ? `<div style="font-size:12px; color:var(--cream-700);">📌 ${c.notes}</div>` : ''}
        <div class="item-card-actions" style="flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openCustomerStatementById(${c.id}, false)" title="Generar Estado de Cuenta en PDF y enviar por Correo o WhatsApp">
            <i class="ti ti-file-type-pdf"></i> Estado Cuenta PDF
          </button>
          <button class="btn btn-accent btn-sm" onclick="openCustomerStatusDetail(${c.id})">
            <i class="ti ti-report-money"></i> Ver Estatus
          </button>
          <button class="btn btn-secondary btn-sm" onclick="viewCustomerOrders(${c.id})">
            <i class="ti ti-clipboard-list"></i> Pedidos
          </button>
          ${whatsappLink ? `
            <a href="${whatsappLink}" target="_blank" class="btn btn-secondary btn-sm" style="color:#059669;">
              <i class="ti ti-brand-whatsapp"></i> WhatsApp
            </a>` : ''}
          <button class="btn btn-secondary btn-sm" onclick="openNewOrderWithCustomer(${c.id})">
            <i class="ti ti-plus"></i> Pedido
          </button>
          <button class="btn btn-secondary btn-sm" title="Editar Cliente" onclick="openEditCustomerModal(${c.id})">
            <i class="ti ti-edit"></i> Editar
          </button>
          <button class="btn btn-danger btn-sm btn-icon" title="Eliminar Cliente" onclick="confirmDeleteCustomer(${c.id}, '${escapeQuotes(c.name)}')">
            <i class="ti ti-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

// Abrir modal de Edición de Cliente
function openEditCustomerModal(customerId) {
  const customer = AppState.customers.find(c => c.id === customerId);
  if (!customer) return;

  document.getElementById('form-new-customer').reset();
  document.getElementById('cust-edit-id').value = customer.id;
  document.getElementById('modal-customer-title').innerHTML = '<i class="ti ti-edit"></i> Editar Cliente';
  document.getElementById('btn-save-customer').innerHTML = '<i class="ti ti-check"></i> Actualizar Cliente';

  document.getElementById('cust-name-input').value = customer.name;
  document.getElementById('cust-phone-input').value = customer.phone || '';
  document.getElementById('cust-email-input').value = customer.email || '';
  document.getElementById('cust-address-input').value = customer.address || '';
  document.getElementById('cust-notes-input').value = customer.notes || '';

  populateAssociationSelects();
  const typeSel = document.getElementById('cust-client-type-select');
  const assocSel = document.getElementById('cust-association-select');
  const assocNameEl = document.getElementById('cust-association-name-input');
  const assocPctEl = document.getElementById('cust-association-pct-input');
  if (typeSel) typeSel.value = customer.client_type || 'VENTA_DIRECTA';
  if (assocSel) {
    if (customer.association_id) {
      assocSel.value = String(customer.association_id);
    } else if (customer.association_name) {
      const match = (AppState.associations || []).find(a => (a.name || '').trim().toLowerCase() === customer.association_name.trim().toLowerCase());
      assocSel.value = match ? String(match.id) : '';
    } else {
      assocSel.value = '';
    }
  }
  if (assocNameEl) assocNameEl.value = customer.association_name || '';
  if (assocPctEl) {
    assocPctEl.value = (customer.association_commission_pct !== null && customer.association_commission_pct !== undefined && customer.association_commission_pct !== '')
      ? customer.association_commission_pct
      : '';
  }
  onCustomerAssociationSelectChange();
  toggleCustomerAssociationFields();

  UI.openModal('modal-new-customer');
}

// Eliminar cliente
async function confirmDeleteCustomer(customerId, name) {
  if (!confirm(`¿Estás seguro de eliminar al cliente '${name}' del directorio?`)) {
    return;
  }

  try {
    const res = await API.deleteCustomer(customerId, false);
    UI.showToast(res.message, 'success');
    await refreshCustomersState();
    renderCustomersList();
    if (AppState.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    if (err.data && err.data.has_orders) {
      if (confirm(`${err.data.error}\n\nPresiona 'Aceptar' para forzar la eliminación definitiva de este cliente y todo su historial.`)) {
        try {
          const resForce = await API.deleteCustomer(customerId, true);
          UI.showToast(resForce.message, 'success');
          await Promise.all([refreshCustomersState(), refreshInventoryState()]);
          renderCustomersList();
          if (AppState.currentView === 'dashboard') loadDashboard();
        } catch (forceErr) {
          UI.showToast(forceErr.message, 'error');
        }
      }
    } else {
      UI.showToast(err.message, 'error');
    }
  }
}

// ==================== MÓDULO DE FINANZAS Y MÉTRICAS ====================
let activeMetricsOptions = { period: 'month' };

function filterMetricsPeriod(period) {
  const fromEl = document.getElementById('metrics-date-from');
  const toEl = document.getElementById('metrics-date-to');
  const monthEl = document.getElementById('metrics-month-picker');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (monthEl) monthEl.value = '';
  const clearBtn = document.getElementById('btn-clear-metrics-range');
  if (clearBtn) clearBtn.style.display = 'none';

  loadMetrics({ period });
}

function handleMetricsCustomDateChange() {
  const clearBtn = document.getElementById('btn-clear-metrics-range');
  if (clearBtn) clearBtn.style.display = 'inline-block';
}

function applyMetricsCustomRange() {
  const fromEl = document.getElementById('metrics-date-from');
  const toEl = document.getElementById('metrics-date-to');
  let from = fromEl ? fromEl.value : '';
  let to = toEl ? toEl.value : '';

  if (!from && !to) {
    UI.showToast('Por favor selecciona una fecha o rango de fechas.', 'warning');
    return;
  }

  if (from && !to) to = from;
  if (!from && to) from = to;

  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`metrics-tab-${p}`);
    if (btn) btn.classList.remove('active');
  });

  const clearBtn = document.getElementById('btn-clear-metrics-range');
  if (clearBtn) clearBtn.style.display = 'inline-block';

  const monthEl = document.getElementById('metrics-month-picker');
  if (monthEl) monthEl.value = '';

  loadMetrics({ start_date: from, end_date: to });
}

function filterMetricsByMonth(monthStr) {
  if (!monthStr) return;
  const [y, m] = monthStr.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const from = `${monthStr}-01`;
  const to = `${monthStr}-${String(lastDay).padStart(2, '0')}`;

  const fromEl = document.getElementById('metrics-date-from');
  const toEl = document.getElementById('metrics-date-to');
  if (fromEl) fromEl.value = from;
  if (toEl) toEl.value = to;

  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`metrics-tab-${p}`);
    if (btn) btn.classList.remove('active');
  });

  const clearBtn = document.getElementById('btn-clear-metrics-range');
  if (clearBtn) clearBtn.style.display = 'inline-block';

  loadMetrics({ start_date: from, end_date: to });
}

function clearMetricsCustomRange() {
  const fromEl = document.getElementById('metrics-date-from');
  const toEl = document.getElementById('metrics-date-to');
  const monthEl = document.getElementById('metrics-month-picker');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (monthEl) monthEl.value = '';
  const clearBtn = document.getElementById('btn-clear-metrics-range');
  if (clearBtn) clearBtn.style.display = 'none';
  filterMetricsPeriod('month');
}

let currentMetricsIngredients = [];
let lastMetricsData = null;

async function loadMetrics(options = 'month') {
  const params = typeof options === 'string' ? { period: options } : options;
  activeMetricsOptions = params;

  if (params.period) {
    AppState.metricsPeriod = params.period;
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`metrics-tab-${p}`);
      if (btn) btn.classList.toggle('active', p === params.period);
    });
  } else {
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`metrics-tab-${p}`);
      if (btn) btn.classList.remove('active');
    });
  }

  try {
    const data = await API.getMetrics(params);
    lastMetricsData = data;
    document.getElementById('fin-revenue').textContent = UI.formatCurrency(data.summary.total_revenue);
    document.getElementById('fin-orders-count').textContent = `${data.summary.total_orders} pedidos`;
    document.getElementById('fin-costs').textContent = UI.formatCurrency(data.summary.total_cost);
    document.getElementById('fin-net-profit').textContent = UI.formatCurrency(data.summary.net_profit);
    document.getElementById('fin-margin').textContent = `Margen: ${data.summary.profit_margin_pct}%`;
    document.getElementById('fin-receivables').textContent = UI.formatCurrency(data.summary.global_receivables);

    // Top productos
    const topContainer = document.getElementById('metrics-top-products-list');
    if (data.top_products.length === 0) {
      topContainer.innerHTML = '<div style="color:var(--cream-500); font-size:13px;">Sin ventas registradas en el período seleccionado.</div>';
    } else {
      topContainer.innerHTML = data.top_products.map((tp, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 0; border-bottom:1px dashed var(--cream-200); font-size:13px;">
          <div>
            <strong>#${idx + 1} ${tp.name}</strong>
            <div style="font-size:11px; color:var(--cream-500);">${tp.units_sold} unidades vendidas</div>
          </div>
          <div style="text-align:right;">
            <div style="font-weight:700; color:var(--primary-900);">${UI.formatCurrency(tp.total_revenue)}</div>
            <div style="font-size:11px; color:var(--success);">Ganancia: ${UI.formatCurrency(tp.profit)}</div>
          </div>
        </div>
      `).join('');
    }

    // Resumen de estado de pedidos por producto
    currentProductStatusList = data.products_order_status || [];
    renderProductStatusTable();

    // Cantidades de ingredientes consumidos
    currentMetricsIngredients = data.ingredients_consumed || [];
    currentMetricsRecipes = data.recipes_consumed || [];
    renderMetricsIngredientsTable();
    renderMetricsRecipesTable();

    // Gráfico Chart.js
    renderSalesCostChart(data.daily_chart);
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

let currentProductStatusList = [];
let activeProductStatusFilter = 'all';

function renderProductStatusTable() {
  const tbody = document.getElementById('metrics-product-status-tbody');
  if (!tbody) return;

  let list = currentProductStatusList || [];
  if (activeProductStatusFilter === 'pending') {
    list = list.filter(p => p.pending_units > 0);
  } else if (activeProductStatusFilter === 'delivered') {
    list = list.filter(p => p.pending_units === 0 && p.delivered_units > 0);
  }

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center; padding:24px; color:var(--cream-500); font-size:13px;">
          No hay pedidos registrados para este período o filtro seleccionado.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = list.map(item => {
    const hasPending = item.pending_units > 0;

    const details = [];
    if (item.status_pending > 0) details.push(`<span title="Pendiente de hornear" style="color:#d97706; font-weight:600;">🕒 ${item.status_pending} pend.</span>`);
    if (item.status_baking > 0) details.push(`<span title="En preparación / horno" style="color:#ea580c; font-weight:600;">👨‍🍳 ${item.status_baking} horno</span>`);
    if (item.status_ready > 0) details.push(`<span title="Listo para entregar" style="color:#0284c7; font-weight:600;">📦 ${item.status_ready} listo</span>`);
    const detailsHtml = details.length > 0 ? `<div style="font-size:10px; margin-top:3px; display:flex; justify-content:center; gap:6px; flex-wrap:wrap;">${details.join('')}</div>` : '';

    return `
      <tr onclick="openProductOrdersDetailModal(${item.id})" title="Haz clic para ver el detalle de pedidos y estatus de ${escapeQuotes(item.name)}" style="border-bottom:1px solid var(--cream-100); transition:background 0.15s; cursor:pointer;" onmouseover="this.style.background='#f0fdfa'" onmouseout="this.style.background='transparent'">
        <td style="padding:10px 12px;">
          <div style="font-weight:700; color:var(--cream-900); font-size:13px; display:flex; align-items:center; gap:6px;">
            <span>${item.name}</span>
            <i class="ti ti-chevron-right" style="font-size:14px; color:var(--primary-600);"></i>
          </div>
          <div style="font-size:11px; color:var(--cream-500);">${item.category} • ${item.orders_count} pedido(s) • <span style="color:var(--primary-700); font-weight:600;">Ver detalle</span></div>
        </td>
        <td style="padding:10px 8px; text-align:center;">
          <span style="font-weight:700; font-size:12px; color:var(--primary-900); background:var(--primary-50); padding:3px 8px; border-radius:6px; border:1px solid var(--primary-200); display:inline-block;">
            ${item.total_units} ${item.yield_unit || 'unid'}
          </span>
        </td>
        <td style="padding:10px 8px; text-align:center;">
          ${item.delivered_units > 0 
            ? `<span style="font-weight:700; font-size:12px; color:#065f46; background:#ecfdf5; padding:3px 8px; border-radius:6px; border:1px solid #a7f3d0; display:inline-block;">
                 <i class="ti ti-check"></i> ${item.delivered_units}
               </span>`
            : `<span style="color:var(--cream-400); font-size:12px;">0</span>`
          }
        </td>
        <td style="padding:10px 8px; text-align:center;">
          ${hasPending 
            ? `<div>
                 <span style="font-weight:700; font-size:12px; color:#9a3412; background:#fff7ed; padding:3px 8px; border-radius:6px; border:1px solid #fed7aa; display:inline-block;">
                   ⏳ ${item.pending_units} pendientes
                 </span>
                 ${detailsHtml}
               </div>`
            : `<span style="color:var(--success); font-weight:700; font-size:12px;"><i class="ti ti-circle-check"></i> Completado</span>`
          }
        </td>
        <td style="padding:10px 12px; text-align:right; font-weight:700; color:var(--primary-950);">
          ${UI.formatCurrency(item.total_revenue)}
        </td>
        <td style="padding:10px 12px; text-align:right;">
          ${item.pending_revenue > 0 
            ? `<span style="font-weight:700; color:#dc2626;">${UI.formatCurrency(item.pending_revenue)}</span>`
            : `<span style="color:var(--success); font-weight:600;">₡0</span>`
          }
        </td>
      </tr>
    `;
  }).join('');
}

function filterProductStatusView(filter) {
  activeProductStatusFilter = filter;
  ['all', 'pending', 'delivered'].forEach(f => {
    const chip = document.getElementById(`prod-status-chip-${f}`);
    if (chip) chip.classList.toggle('active', f === filter);
  });
  renderProductStatusTable();
}

// --- Modal de Detalle de Pedidos por Producto (al hacer clic en la tabla de Finanzas) ---
let activeProductDetailId = null;
let activeProductDetailFilter = 'pending';

function openProductOrdersDetailModal(productId, keepCurrentFilter = false) {
  const item = (currentProductStatusList || []).find(p => String(p.id) === String(productId));
  if (!item) {
    UI.showToast('No se encontró el detalle de este producto en el período actual.', 'warning');
    return;
  }

  activeProductDetailId = item.id;
  if (!keepCurrentFilter) {
    activeProductDetailFilter = item.pending_units > 0 ? 'pending' : 'all';
    const searchEl = document.getElementById('prod-det-search');
    if (searchEl) searchEl.value = '';
  }

  const periodLabel = getMetricsPeriodLabel(activeMetricsOptions);
  const titleEl = document.getElementById('modal-prod-detail-title');
  const subEl = document.getElementById('modal-prod-detail-subtitle');
  if (titleEl) titleEl.innerHTML = `<i class="ti ti-package"></i> ${item.name}`;
  if (subEl) subEl.textContent = `${item.category || 'Producto'} • Período: ${periodLabel} • ${item.orders_count} pedido(s)`;

  const breakdownParts = [];
  if (item.status_pending > 0) breakdownParts.push(`${item.status_pending} pend.`);
  if (item.status_baking > 0) breakdownParts.push(`${item.status_baking} horno`);
  if (item.status_ready > 0) breakdownParts.push(`${item.status_ready} listo`);

  const kpisEl = document.getElementById('modal-prod-detail-kpis');
  if (kpisEl) {
    kpisEl.innerHTML = `
      <div class="stat-card blue" style="padding:10px 12px;">
        <span class="stat-label">Total Pedido</span>
        <span class="stat-value" style="font-size:18px;">${item.total_units} ${item.yield_unit || 'und'}</span>
        <span class="stat-sub">${item.orders_count} pedido(s)</span>
      </div>
      <div class="stat-card mint" style="padding:10px 12px;">
        <span class="stat-label">Entregados</span>
        <span class="stat-value" style="font-size:18px; color:#059669;">${item.delivered_units}</span>
        <span class="stat-sub">${UI.formatCurrency(item.delivered_revenue || 0)}</span>
      </div>
      <div class="stat-card orange" style="padding:10px 12px;">
        <span class="stat-label">Pendientes Entrega</span>
        <span class="stat-value" style="font-size:18px; color:${item.pending_units > 0 ? '#c2410c' : '#059669'};">${item.pending_units}</span>
        <span class="stat-sub">${breakdownParts.length > 0 ? breakdownParts.join(' • ') : 'Sin pendientes'}</span>
      </div>
      <div class="stat-card red" style="padding:10px 12px;">
        <span class="stat-label">Saldo x Entregar</span>
        <span class="stat-value" style="font-size:18px; color:${(item.pending_revenue || 0) > 0 ? '#dc2626' : '#059669'};">${UI.formatCurrency(item.pending_revenue || 0)}</span>
        <span class="stat-sub">Total ventas: ${UI.formatCurrency(item.total_revenue || 0)}</span>
      </div>
    `;
  }

  const allOrders = item.orders || [];
  const pendingCount = allOrders.filter(o => o.status !== 'ENTREGADO' && o.status !== 'CANCELADO').length;
  const deliveredCount = allOrders.filter(o => o.status === 'ENTREGADO').length;

  const chipPending = document.getElementById('prod-det-chip-pending');
  const chipAll = document.getElementById('prod-det-chip-all');
  const chipDelivered = document.getElementById('prod-det-chip-delivered');
  if (chipPending) chipPending.textContent = `⏳ Pendientes (${pendingCount})`;
  if (chipAll) chipAll.textContent = `Todos (${allOrders.length})`;
  if (chipDelivered) chipDelivered.textContent = `✅ Entregados (${deliveredCount})`;

  filterProductOrdersDetail(activeProductDetailFilter);
  UI.openModal('modal-product-orders-detail');
}

function filterProductOrdersDetail(filter) {
  activeProductDetailFilter = filter;
  ['pending', 'all', 'delivered'].forEach(f => {
    const chip = document.getElementById(`prod-det-chip-${f}`);
    if (chip) chip.classList.toggle('active', f === filter);
  });
  renderProductOrdersDetailList();
}

function renderProductOrdersDetailList() {
  const container = document.getElementById('modal-prod-detail-list');
  if (!container) return;

  const item = (currentProductStatusList || []).find(p => String(p.id) === String(activeProductDetailId));
  if (!item) {
    container.innerHTML = '<div style="text-align:center; padding:24px; color:var(--cream-500);">Sin datos para mostrar.</div>';
    return;
  }

  const query = (document.getElementById('prod-det-search')?.value || '').trim().toLowerCase();
  let list = item.orders || [];

  if (activeProductDetailFilter === 'pending') {
    list = list.filter(o => o.status !== 'ENTREGADO' && o.status !== 'CANCELADO');
  } else if (activeProductDetailFilter === 'delivered') {
    list = list.filter(o => o.status === 'ENTREGADO');
  }

  if (query) {
    list = list.filter(o =>
      (o.customer_name || '').toLowerCase().includes(query) ||
      (o.order_number || '').toLowerCase().includes(query) ||
      (o.notes || '').toLowerCase().includes(query)
    );
  }

  if (list.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:28px 16px; color:var(--cream-500); background:var(--cream-50); border-radius:var(--radius-md); border:1px dashed var(--cream-300);">
        <i class="ti ti-circle-check" style="font-size:28px; display:block; margin-bottom:6px; color:var(--primary-600);"></i>
        No hay pedidos ${activeProductDetailFilter === 'pending' ? 'pendientes' : (activeProductDetailFilter === 'delivered' ? 'entregados' : '')} para este producto con el filtro actual.
      </div>
    `;
    return;
  }

  const unitLabel = item.yield_unit || 'und';
  container.innerHTML = list.map(o => {
    const isPending = o.status !== 'ENTREGADO' && o.status !== 'CANCELADO';
    const hasBalance = (o.order_balance || 0) > 0.01;
    let nextStatusBtn = '';
    if (o.status === 'PENDIENTE') {
      nextStatusBtn = `
        <button class="btn btn-secondary btn-sm" style="font-size:11px; min-height:30px;" onclick="updateOrderStatusFromProductDetail(${o.order_id}, 'EN_PREPARACION')">
          <i class="ti ti-flame"></i> Preparar
        </button>
        <button class="btn btn-primary btn-sm" style="font-size:11px; min-height:30px;" onclick="updateOrderStatusFromProductDetail(${o.order_id}, 'ENTREGADO')">
          <i class="ti ti-check"></i> Entregar
        </button>`;
    } else if (o.status === 'EN_PREPARACION') {
      nextStatusBtn = `
        <button class="btn btn-secondary btn-sm" style="font-size:11px; min-height:30px;" onclick="updateOrderStatusFromProductDetail(${o.order_id}, 'LISTO')">
          <i class="ti ti-package"></i> Listo
        </button>
        <button class="btn btn-primary btn-sm" style="font-size:11px; min-height:30px;" onclick="updateOrderStatusFromProductDetail(${o.order_id}, 'ENTREGADO')">
          <i class="ti ti-check"></i> Entregar
        </button>`;
    } else if (o.status === 'LISTO') {
      nextStatusBtn = `
        <button class="btn btn-primary btn-sm" style="font-size:11px; min-height:30px;" onclick="updateOrderStatusFromProductDetail(${o.order_id}, 'ENTREGADO')">
          <i class="ti ti-check"></i> Marcar Entregado
        </button>`;
    } else if (o.status === 'ENTREGADO') {
      nextStatusBtn = `
        <button class="btn btn-secondary btn-sm" style="font-size:11px; min-height:30px;" onclick="if(confirm('¿Revertir pedido #${escapeQuotes(o.order_number)} a PENDIENTE?')) updateOrderStatusFromProductDetail(${o.order_id}, 'PENDIENTE')">
          <i class="ti ti-arrow-back-up"></i> Revertir a Pendiente
        </button>`;
    }

    return `
      <div style="background:#fff; border:1px solid ${isPending ? '#fed7aa' : 'var(--cream-200)'}; border-left:4px solid ${isPending ? '#ea580c' : '#059669'}; border-radius:var(--radius-md); padding:10px 12px; display:flex; flex-direction:column; gap:6px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:8px;">
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong style="font-size:14px; color:var(--cream-900);">${o.customer_name}</strong>
              <span style="font-size:11px; font-weight:700; color:var(--primary-800); background:var(--primary-50); padding:2px 7px; border-radius:999px; border:1px solid var(--primary-200);">#${o.order_number}</span>
              ${UI.getStatusBadge(o.status)}
              ${UI.getPaymentBadge(o.payment_status)}
            </div>
            <div style="font-size:12px; color:var(--cream-600); margin-top:3px;">
              📅 <strong>${UI.formatDate(o.delivery_date)}</strong>${o.delivery_time ? ` • 🕒 ${o.delivery_time}` : ''} • ${o.delivery_type === 'DOMICILIO' ? '🛵 Domicilio' : '🏠 Retiro'}${o.customer_phone ? ` • 📱 ${o.customer_phone}` : ''}
            </div>
          </div>
          <div style="text-align:right;">
            <span style="font-weight:800; font-size:13px; color:#0f766e; background:#f0fdfa; padding:3px 9px; border-radius:6px; border:1px solid #99f6e4; display:inline-block;">
              ${o.quantity} ${unitLabel}
            </span>
            <div style="font-size:12px; font-weight:700; color:var(--cream-900); margin-top:2px;">${UI.formatCurrency(o.subtotal)}</div>
            ${hasBalance ? `<div style="font-size:11px; font-weight:700; color:#dc2626;">Saldo pedido: ${UI.formatCurrency(o.order_balance)}</div>` : ''}
          </div>
        </div>
        ${o.notes ? `<div style="font-size:11px; color:var(--cream-700); background:var(--cream-50); padding:4px 8px; border-radius:4px;">📝 ${o.notes}</div>` : ''}
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; padding-top:4px; border-top:1px dashed var(--cream-200);">
          ${nextStatusBtn}
          ${hasBalance ? `<button class="btn btn-accent btn-sm" style="font-size:11px; min-height:30px;" onclick="openPaymentModal(${o.order_id})"><i class="ti ti-cash"></i> Registrar Abono</button>` : ''}
          <button class="btn btn-secondary btn-sm" style="font-size:11px; min-height:30px; margin-left:auto;" onclick="openTicketModal(${o.order_id})">
            <i class="ti ti-receipt"></i> Ver Comprobante
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function updateOrderStatusFromProductDetail(orderId, newStatus) {
  try {
    await API.updateOrderStatus(orderId, newStatus);
    UI.showToast(`Estado actualizado a ${newStatus.replace('_', ' ')}`, 'success');
    await loadMetrics(activeMetricsOptions || 'month');
    if (activeProductDetailId !== null) {
      const stillExists = (currentProductStatusList || []).some(p => String(p.id) === String(activeProductDetailId));
      if (stillExists) {
        openProductOrdersDetailModal(activeProductDetailId, true);
      } else {
        UI.closeModal('modal-product-orders-detail');
      }
    }
  } catch (err) {
    UI.showToast('Error al actualizar estado: ' + err.message, 'error');
  }
}

function renderSalesCostChart(dailyData) {
  const ctx = document.getElementById('salesCostChart');
  if (!ctx) return;

  if (AppState.chartInstance) {
    AppState.chartInstance.destroy();
  }

  const labels = dailyData.map(d => UI.formatDate(d.date));
  const revenues = dailyData.map(d => d.revenue);
  const costs = dailyData.map(d => d.cost);

  AppState.chartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Ventas (Ingresos)',
          data: revenues,
          backgroundColor: '#14b8a6',
          borderRadius: 6
        },
        {
          label: 'Costo Insumos',
          data: costs,
          backgroundColor: '#f87171',
          borderRadius: 6
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'top', labels: { boxWidth: 12, font: { family: 'Outfit', size: 12 } } }
      },
      scales: {
        y: { beginAtZero: true, grid: { color: '#f3ebe1' } },
        x: { grid: { display: false } }
      }
    }
  });
}

// Variables globales para ingredientes y recetas consumidas en métricas
let currentMetricsRecipes = [];
let activeMetricsIngredientsView = 'global';

function switchMetricsIngredientsView(view) {
  activeMetricsIngredientsView = view;
  const isGlobal = view === 'global';
  const tabGlobal = document.getElementById('metrics-tab-ing-global');
  const tabRecipes = document.getElementById('metrics-tab-ing-recipes');
  const conGlobal = document.getElementById('metrics-ingredients-consolidated-container');
  const conRecipes = document.getElementById('metrics-ingredients-recipes-container');

  if (tabGlobal) tabGlobal.classList.toggle('active', isGlobal);
  if (tabRecipes) tabRecipes.classList.toggle('active', !isGlobal);
  if (conGlobal) conGlobal.style.display = isGlobal ? 'block' : 'none';
  if (conRecipes) conRecipes.style.display = !isGlobal ? 'flex' : 'none';

  if (!isGlobal) {
    renderMetricsRecipesTable();
  }
}

function renderMetricsIngredientsTable() {
  const tbody = document.getElementById('metrics-ingredients-tbody');
  const totalCostEl = document.getElementById('metrics-ingredients-total-cost');
  if (!tbody) return;

  const searchInput = document.getElementById('metrics-ingredient-search');
  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';

  let list = currentMetricsIngredients || [];
  if (query) {
    list = list.filter(i => (i.ingredient_name || '').toLowerCase().includes(query) || (i.ingredient_category || '').toLowerCase().includes(query));
  }

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" style="text-align:center; padding:24px; color:var(--cream-500); font-size:13px;">
          No hay consumo de ingredientes registrado para este período.
        </td>
      </tr>
    `;
    if (totalCostEl) totalCostEl.textContent = UI.formatCurrency(0);
    return;
  }

  const totalCost = list.reduce((sum, item) => sum + (parseFloat(item.total_cost) || 0), 0);
  if (totalCostEl) totalCostEl.textContent = UI.formatCurrency(totalCost);

  tbody.innerHTML = list.map(item => `
    <tr style="border-bottom:1px solid var(--cream-100); transition:background 0.15s;" onmouseover="this.style.background='var(--cream-50)'" onmouseout="this.style.background='transparent'">
      <td style="padding:10px 12px; font-weight:700; color:var(--cream-900);">
        ${item.ingredient_name}
      </td>
      <td style="padding:10px 8px; color:var(--cream-600); font-size:12px;">
        ${item.ingredient_category || '—'}
      </td>
      <td style="padding:10px 8px; text-align:center;">
        <span style="font-weight:700; font-size:12px; color:var(--primary-900); background:var(--primary-50); padding:3px 8px; border-radius:6px; border:1px solid var(--primary-200); display:inline-block;">
          ${item.total_used} ${item.ingredient_unit}
        </span>
      </td>
      <td style="padding:10px 8px; text-align:right; color:var(--cream-700);">
        ${UI.formatCurrency(item.cost_per_unit)}/${item.ingredient_unit}
      </td>
      <td style="padding:10px 12px; text-align:right; font-weight:700; color:var(--primary-950);">
        ${UI.formatCurrency(item.total_cost)}
      </td>
      <td style="padding:10px 8px; text-align:center; color:var(--cream-600); font-size:12px;">
        ${item.orders_count || 1} pedido(s)
      </td>
    </tr>
  `).join('');
}

// Generador HTML para el desglose de productos y sus recetas de ingredientes usados
function buildRecipesConsumptionHTML(recipesList, query = '') {
  let list = recipesList || [];
  if (query) {
    const q = query.toLowerCase();
    list = list.filter(r => 
      (r.product_name || '').toLowerCase().includes(q) ||
      (r.product_category || '').toLowerCase().includes(q) ||
      (r.ingredients && r.ingredients.some(ing => (ing.ingredient_name || '').toLowerCase().includes(q) || (ing.ingredient_category || '').toLowerCase().includes(q)))
    );
  }

  if (list.length === 0) {
    return `
      <div style="text-align:center; padding:28px 16px; color:var(--cream-500); font-size:13px; background:var(--cream-50); border-radius:var(--radius-md); border:1px dashed var(--cream-300);">
        <i class="ti ti-tools-kitchen-2" style="font-size:24px; display:block; margin-bottom:6px; color:var(--cream-400);"></i>
        No se encontraron recetas ni insumos consumidos para el período o búsqueda especificada.
      </div>
    `;
  }

  return list.map(recipe => {
    const ingredients = recipe.ingredients || [];
    const hasIngredients = ingredients.length > 0;
    const yieldUnitStr = recipe.yield_unit || 'unds';
    const totalIngredientsCost = recipe.total_ingredients_cost || ingredients.reduce((sum, ing) => sum + (parseFloat(ing.total_cost) || 0), 0);

    const rowsHtml = hasIngredients ? ingredients.map(ing => `
      <tr style="border-bottom:1px solid var(--cream-100); transition:background 0.15s;" onmouseover="this.style.background='var(--cream-50)'" onmouseout="this.style.background='transparent'">
        <td style="padding:8px 12px; font-weight:700; color:var(--cream-900);">
          ${ing.ingredient_name}
        </td>
        <td style="padding:8px 8px; color:var(--cream-600); font-size:11px;">
          ${ing.ingredient_category || '—'}
        </td>
        <td style="padding:8px 8px; text-align:center; color:var(--cream-600); font-size:11px;">
          ${ing.base_quantity} ${ing.ingredient_unit}
        </td>
        <td style="padding:8px 8px; text-align:center;">
          <span style="font-weight:700; font-size:12px; color:var(--primary-900); background:var(--primary-50); padding:3px 8px; border-radius:6px; border:1px solid var(--primary-200); display:inline-block;">
            ${ing.total_used} ${ing.ingredient_unit}
          </span>
        </td>
        <td style="padding:8px 8px; text-align:right; color:var(--cream-700); font-size:12px;">
          ${UI.formatCurrency(ing.cost_per_unit)}/${ing.ingredient_unit}
        </td>
        <td style="padding:8px 12px; text-align:right; font-weight:700; color:var(--primary-950);">
          ${UI.formatCurrency(ing.total_cost)}
        </td>
      </tr>
    `).join('') : `
      <tr>
        <td colspan="6" style="padding:14px; text-align:center; color:var(--cream-500); font-style:italic; font-size:12px;">
          Este producto no tiene insumos configurados en su receta.
        </td>
      </tr>
    `;

    return `
      <div style="background:#fff; border:1px solid var(--cream-200); border-radius:var(--radius-md); overflow:hidden; box-shadow:var(--shadow-sm); margin-bottom:6px;">
        <div style="background:var(--cream-50); border-bottom:1px solid var(--cream-200); padding:12px 14px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
          <div>
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="font-size:15px; font-weight:800; color:var(--cream-900);">
                <i class="ti ti-cake" style="color:var(--primary-600);"></i> ${recipe.product_name}
              </span>
              <span class="badge" style="background:#e0f2fe; color:#0369a1; font-weight:800; font-size:12px; border:1px solid #bae6fd; padding:3px 8px;">
                <i class="ti ti-box"></i> ${recipe.total_units_sold} ${yieldUnitStr} elaboradas
              </span>
              <span class="badge" style="background:var(--cream-200); color:var(--cream-800); font-size:11px;">
                ${recipe.product_category || 'General'}
              </span>
            </div>
            <div style="font-size:11px; color:var(--cream-600); margin-top:4px;">
              Receta base rinde: ${recipe.yield_quantity || 1} ${yieldUnitStr} • En ${recipe.orders_count || 1} pedido(s)
            </div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:10px; color:var(--cream-600); text-transform:uppercase; font-weight:700; letter-spacing:0.5px;">Total Materia Prima</div>
            <div style="font-size:15px; font-weight:800; color:var(--primary-800);">
              ${UI.formatCurrency(totalIngredientsCost)}
            </div>
          </div>
        </div>

        <div style="overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; min-width:580px; font-size:12px;">
            <thead>
              <tr style="background:#fcfbf9; border-bottom:1px solid var(--cream-200); color:var(--cream-700); text-transform:uppercase; font-size:10px; letter-spacing:0.5px;">
                <th style="padding:8px 12px; text-align:left;">Ingrediente / Insumo</th>
                <th style="padding:8px 8px; text-align:left;">Categoría</th>
                <th style="padding:8px 8px; text-align:center;">Base x Receta</th>
                <th style="padding:8px 8px; text-align:center;">Cantidad Total Usada</th>
                <th style="padding:8px 8px; text-align:right;">Costo Unit.</th>
                <th style="padding:8px 12px; text-align:right;">Total Insumo</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
            <tfoot>
              <tr style="background:#fcfbf9; border-top:1px solid var(--cream-200); font-weight:700;">
                <td colspan="5" style="padding:8px 12px; text-align:right; color:var(--cream-800); font-size:12px;">
                  Total Insumos Usados para ${recipe.total_units_sold} ${yieldUnitStr}:
                </td>
                <td style="padding:8px 12px; text-align:right; color:var(--primary-900); font-weight:800; font-size:13px;">
                  ${UI.formatCurrency(totalIngredientsCost)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    `;
  }).join('');
}

function renderMetricsRecipesTable() {
  const container = document.getElementById('metrics-ingredients-recipes-container');
  if (!container) return;
  const searchInput = document.getElementById('metrics-ingredient-search');
  const query = searchInput ? searchInput.value.trim() : '';
  container.innerHTML = buildRecipesConsumptionHTML(currentMetricsRecipes, query);
}

// ==================== MÓDULO DE HISTÓRICO DE INVENTARIO & CONSUMO ====================
let currentInvHistConsumption = [];
let currentInvHistRecipes = [];
let currentInvHistMovements = [];
let activeInvHistPeriod = 'all';
let activeInvHistRecipesPeriod = 'all';

async function openInventoryHistoryModal() {
  UI.openModal('modal-inventory-history');
  switchInventoryHistorySubTab('consumption');
  await loadInventoryConsumptionModal(activeInvHistPeriod);
}

function switchInventoryHistorySubTab(tab) {
  const isConsumption = tab === 'consumption';
  const isRecipes = tab === 'recipes';
  const isMovements = tab === 'movements';

  const tabCons = document.getElementById('inv-hist-tab-consumption');
  const tabRec = document.getElementById('inv-hist-tab-recipes');
  const tabMov = document.getElementById('inv-hist-tab-movements');

  const subCons = document.getElementById('inv-hist-subview-consumption');
  const subRec = document.getElementById('inv-hist-subview-recipes');
  const subMov = document.getElementById('inv-hist-subview-movements');

  if (tabCons) tabCons.classList.toggle('active', isConsumption);
  if (tabRec) tabRec.classList.toggle('active', isRecipes);
  if (tabMov) tabMov.classList.toggle('active', isMovements);

  if (subCons) subCons.style.display = isConsumption ? 'flex' : 'none';
  if (subRec) subRec.style.display = isRecipes ? 'flex' : 'none';
  if (subMov) subMov.style.display = isMovements ? 'flex' : 'none';

  if (isRecipes && currentInvHistRecipes.length === 0) {
    loadInventoryRecipesModal(activeInvHistRecipesPeriod);
  } else if (isMovements && currentInvHistMovements.length === 0) {
    loadInventoryMovementsModal();
  }
}

function applyInventoryRecipesCustomRange() {
  const fromEl = document.getElementById('inv-hist-rec-date-from');
  const toEl = document.getElementById('inv-hist-rec-date-to');
  let from = fromEl ? fromEl.value : '';
  let to = toEl ? toEl.value : '';

  if (!from && !to) {
    UI.showToast('Por favor selecciona una fecha o rango.', 'warning');
    return;
  }
  if (from && !to) to = from;
  if (!from && to) from = to;

  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`inv-hist-rec-period-${p}`);
    if (btn) btn.classList.remove('active');
  });

  loadInventoryRecipesModal({ start_date: from, end_date: to });
}

async function loadInventoryRecipesModal(options = 'all') {
  const params = typeof options === 'string' ? { period: options } : options;
  if (params.period) {
    activeInvHistRecipesPeriod = params.period;
    const fromEl = document.getElementById('inv-hist-rec-date-from');
    const toEl = document.getElementById('inv-hist-rec-date-to');
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`inv-hist-rec-period-${p}`);
      if (btn) btn.classList.toggle('active', p === params.period);
    });
  } else {
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`inv-hist-rec-period-${p}`);
      if (btn) btn.classList.remove('active');
    });
  }

  try {
    const list = await API.getRecipesConsumption(params);
    currentInvHistRecipes = list || [];
    renderInventoryRecipesTable();
  } catch (err) {
    UI.showToast('Error cargando recetas consumidas: ' + err.message, 'error');
  }
}

function renderInventoryRecipesTable() {
  const container = document.getElementById('inv-hist-recipes-list-container');
  if (!container) return;
  const searchInput = document.getElementById('inv-hist-search-recipes');
  const query = searchInput ? searchInput.value.trim() : '';
  container.innerHTML = buildRecipesConsumptionHTML(currentInvHistRecipes, query);
}

function applyInventoryConsumptionCustomRange() {
  const fromEl = document.getElementById('inv-hist-date-from');
  const toEl = document.getElementById('inv-hist-date-to');
  let from = fromEl ? fromEl.value : '';
  let to = toEl ? toEl.value : '';

  if (!from && !to) {
    UI.showToast('Por favor selecciona una fecha o rango.', 'warning');
    return;
  }
  if (from && !to) to = from;
  if (!from && to) from = to;

  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`inv-hist-period-${p}`);
    if (btn) btn.classList.remove('active');
  });

  loadInventoryConsumptionModal({ start_date: from, end_date: to });
}

async function loadInventoryConsumptionModal(options = 'all') {
  const params = typeof options === 'string' ? { period: options } : options;
  if (params.period) {
    activeInvHistPeriod = params.period;
    const fromEl = document.getElementById('inv-hist-date-from');
    const toEl = document.getElementById('inv-hist-date-to');
    if (fromEl) fromEl.value = '';
    if (toEl) toEl.value = '';
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`inv-hist-period-${p}`);
      if (btn) btn.classList.toggle('active', p === params.period);
    });
  } else {
    ['today', 'week', 'month', 'all'].forEach(p => {
      const btn = document.getElementById(`inv-hist-period-${p}`);
      if (btn) btn.classList.remove('active');
    });
  }

  try {
    const list = await API.getIngredientsConsumption(params);
    currentInvHistConsumption = list || [];
    renderInventoryConsumptionTable();
  } catch (err) {
    UI.showToast('Error cargando consumo de ingredientes: ' + err.message, 'error');
  }
}

function renderInventoryConsumptionTable() {
  const tbody = document.getElementById('inv-hist-consumption-tbody');
  const totalCostEl = document.getElementById('inv-hist-consumption-total-cost');
  if (!tbody) return;

  const searchInput = document.getElementById('inv-hist-search-consumption');
  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';

  let list = currentInvHistConsumption || [];
  if (query) {
    list = list.filter(i => (i.ingredient_name || '').toLowerCase().includes(query) || (i.ingredient_category || '').toLowerCase().includes(query));
  }

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align:center; padding:20px; color:var(--cream-500);">
          No hay registros de consumo de ingredientes para este período.
        </td>
      </tr>
    `;
    if (totalCostEl) totalCostEl.textContent = UI.formatCurrency(0);
    return;
  }

  const totalCost = list.reduce((sum, item) => sum + (parseFloat(item.total_cost) || 0), 0);
  if (totalCostEl) totalCostEl.textContent = UI.formatCurrency(totalCost);

  tbody.innerHTML = list.map(item => `
    <tr style="border-bottom:1px solid var(--cream-100);">
      <td style="padding:8px 10px; font-weight:700; color:var(--cream-900);">
        ${item.ingredient_name}
      </td>
      <td style="padding:8px 8px; color:var(--cream-600); font-size:12px;">
        ${item.ingredient_category || '—'}
      </td>
      <td style="padding:8px 8px; text-align:center;">
        <span style="font-weight:700; font-size:12px; color:var(--primary-900); background:var(--primary-50); padding:2px 6px; border-radius:4px; border:1px solid var(--primary-200);">
          ${item.total_used} ${item.ingredient_unit}
        </span>
      </td>
      <td style="padding:8px 8px; text-align:right; color:var(--cream-700);">
        ${UI.formatCurrency(item.cost_per_unit)}/${item.ingredient_unit}
      </td>
      <td style="padding:8px 10px; text-align:right; font-weight:700; color:var(--primary-950);">
        ${UI.formatCurrency(item.total_cost)}
      </td>
    </tr>
  `).join('');
}

async function loadInventoryMovementsModal() {
  const typeFilter = document.getElementById('inv-hist-mov-type-filter').value;
  const from = document.getElementById('inv-hist-mov-from') ? document.getElementById('inv-hist-mov-from').value : '';
  const to = document.getElementById('inv-hist-mov-to') ? document.getElementById('inv-hist-mov-to').value : '';

  try {
    const params = { limit: 200 };
    if (typeFilter) params.type = typeFilter;
    if (from) params.start_date = from;
    if (to) params.end_date = to;
    const list = await API.getMovements(params);
    currentInvHistMovements = list || [];
    renderInventoryMovementsTable();
  } catch (err) {
    UI.showToast('Error cargando movimientos de inventario: ' + err.message, 'error');
  }
}

function renderInventoryMovementsTable() {
  const tbody = document.getElementById('inv-hist-movements-tbody');
  if (!tbody) return;

  const searchInput = document.getElementById('inv-hist-search-movements');
  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';

  let list = currentInvHistMovements || [];
  if (query) {
    list = list.filter(m => 
      (m.ingredient_name || '').toLowerCase().includes(query) || 
      (m.reference || '').toLowerCase().includes(query) ||
      (m.notes || '').toLowerCase().includes(query)
    );
  }

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" style="text-align:center; padding:20px; color:var(--cream-500);">
          No se encontraron movimientos de inventario con los filtros seleccionados.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = list.map(m => {
    let typeBadge = '';
    const isOut = (m.type || '').startsWith('SALIDA') || m.type === 'MERMA' || m.type === 'AJUSTE_RESTA';
    if (m.type === 'SALIDA_PEDIDO') {
      typeBadge = `<span class="badge" style="background:#fee2e2; color:#b91c1c; font-size:10px;"><i class="ti ti-clipboard-check"></i> Pedido</span>`;
    } else if (m.type === 'SALIDA_PRODUCCION') {
      typeBadge = `<span class="badge" style="background:#ffedd5; color:#c2410c; font-size:10px;"><i class="ti ti-flame"></i> Producción</span>`;
    } else if (m.type === 'ENTRADA') {
      typeBadge = `<span class="badge badge-mint" style="font-size:10px;"><i class="ti ti-arrow-down-left"></i> Entrada</span>`;
    } else if (m.type === 'MERMA') {
      typeBadge = `<span class="badge" style="background:#fef2f2; color:#991b1b; font-size:10px;">⚠️ Merma</span>`;
    } else {
      typeBadge = `<span class="badge" style="background:var(--cream-200); font-size:10px;">${m.type}</span>`;
    }

    const sign = isOut ? '-' : '+';
    const color = isOut ? '#dc2626' : '#16a34a';

    return `
      <tr style="border-bottom:1px solid var(--cream-100);">
        <td style="padding:6px 10px; font-size:11px; color:var(--cream-700); white-space:nowrap;">
          ${UI.formatDate(m.created_at ? m.created_at.split(' ')[0] : '')}
        </td>
        <td style="padding:6px 8px; font-weight:600; color:var(--cream-900);">
          ${m.ingredient_name}
        </td>
        <td style="padding:6px 8px; text-align:center;">
          ${typeBadge}
        </td>
        <td style="padding:6px 8px; text-align:center; font-weight:700; color:${color};">
          ${sign}${m.quantity} ${m.ingredient_unit}
        </td>
        <td style="padding:6px 10px; font-size:11px; color:var(--cream-800);">
          <div>${m.reference || '—'}</div>
          ${m.notes ? `<div style="color:var(--cream-500); font-size:10px;">${m.notes}</div>` : ''}
        </td>
      </tr>
    `;
  }).join('');
}

// ==================== MODALES Y CONSTRUCTORES ====================

// --- Modal de Nuevo Pedido ---
function openNewOrderModal(preselectedCustomerId = null) {
  const custSelect = document.getElementById('order-customer-select');
  const sorted = [...(AppState.customers || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  custSelect.innerHTML = '<option value="" data-label="-- Seleccione Cliente --">-- Seleccione Cliente --</option>' +
    sorted.map(c => buildCustomerOptionHtml(c)).join('');

  UI.initSearchableSelect('order-customer-select', { placeholder: '🔍 Digita nombre, teléfono o asociación del cliente...' });
  if (preselectedCustomerId) {
    custSelect.value = String(preselectedCustomerId);
  } else {
    custSelect.value = '';
  }
  UI.syncSearchableSelect('order-customer-select');

  // Tipo de venta y asociación del pedido (se preselecciona según el cliente, pero es 100% modificable por pedido)
  populateAssociationSelects();
  const orderSaleSel = document.getElementById('order-sale-type');
  const orderAssocSel = document.getElementById('order-association-select');
  if (orderSaleSel) orderSaleSel.value = 'VENTA_DIRECTA';
  if (orderAssocSel) orderAssocSel.value = '';
  onOrderCustomerSelectChange();

  // Fecha de entrega por defecto: Hoy
  document.getElementById('order-delivery-date').value = UI.getLocalToday();
  document.getElementById('order-delivery-time').value = '15:00';
  document.getElementById('order-delivery-type').value = 'RETIRO';
  toggleOrderAddressField();

  // Limpiar constructor de items
  AppState.orderItemsBuilder = [];
  document.getElementById('order-items-builder').innerHTML = '';
  addOrderItemRow();

  document.getElementById('order-notes').value = '';
  document.getElementById('order-initial-pay-amount').value = '';
  const deductChk = document.getElementById('order-deduct-inventory');
  if (deductChk) deductChk.checked = false;

  UI.openModal('modal-order');
}

function openNewOrderWithCustomer(customerId) {
  openNewOrderModal(customerId);
}

function onOrderCustomerSelectChange() {
  const customerId = document.getElementById('order-customer-select')?.value;
  const saleSel = document.getElementById('order-sale-type');
  const assocSel = document.getElementById('order-association-select');
  if (!saleSel) return;

  if (!customerId) {
    saleSel.value = 'VENTA_DIRECTA';
    if (assocSel) assocSel.value = '';
    toggleOrderSaleTypeFields();
    return;
  }

  const cust = (AppState.customers || []).find(c => String(c.id) === String(customerId));
  if (cust && (cust.client_type || 'VENTA_DIRECTA') === 'ASOCIACION') {
    saleSel.value = 'ASOCIACION';
    if (assocSel) {
      if (cust.association_id) {
        assocSel.value = String(cust.association_id);
      } else if (cust.association_name) {
        const match = (AppState.associations || []).find(a => (a.name || '').trim().toLowerCase() === cust.association_name.trim().toLowerCase());
        assocSel.value = match ? String(match.id) : '';
      } else {
        assocSel.value = '';
      }
    }
  } else {
    saleSel.value = 'VENTA_DIRECTA';
    if (assocSel) assocSel.value = '';
  }
  toggleOrderSaleTypeFields();
}

function toggleOrderSaleTypeFields() {
  const saleType = document.getElementById('order-sale-type')?.value || 'VENTA_DIRECTA';
  const group = document.getElementById('order-association-group');
  if (group) group.style.display = saleType === 'ASOCIACION' ? 'block' : 'none';
  if (saleType === 'ASOCIACION') {
    populateAssociationSelects();
    const assocSel = document.getElementById('order-association-select');
    if (assocSel && !assocSel.value && (AppState.associations || []).length === 1) {
      assocSel.value = String(AppState.associations[0].id);
    }
    updateOrderAssociationHint();
  }
}

function updateOrderAssociationHint() {
  const hint = document.getElementById('order-association-pct-hint');
  const assocSel = document.getElementById('order-association-select');
  if (!hint) return;
  if (!assocSel || !assocSel.value) {
    hint.textContent = (AppState.associations || []).length === 0
      ? 'No hay asociaciones registradas aún. Pulsa "+ Nueva" para crear una.'
      : `Selecciona la asociación correspondiente (retribución por defecto: ${getDefaultAssociationPct()}%).`;
    return;
  }
  const opt = assocSel.options[assocSel.selectedIndex];
  const pct = opt?.dataset?.pct ?? getDefaultAssociationPct();
  const name = opt?.dataset?.name || '';
  hint.textContent = `Este pedido se registrará a través de ${name} con ${pct}% de retribución (no cambia los demás pedidos del cliente).`;
}

function toggleOrderAddressField() {
  const type = document.getElementById('order-delivery-type').value;
  document.getElementById('order-address-group').style.display = type === 'DOMICILIO' ? 'block' : 'none';
}

function addOrderItemRow() {
  const container = document.getElementById('order-items-builder');
  const rowIndex = AppState.orderItemsBuilder.length;

  const row = document.createElement('div');
  row.className = 'order-item-row';
  row.id = `order-item-row-${rowIndex}`;
  row.style.cssText = 'display:grid; grid-template-columns: 1fr 80px 36px; gap:8px; align-items:center;';

  const productOptions = AppState.products.map(p => 
    `<option value="${p.id}" data-price="${p.sale_price}">${p.name} (${UI.formatCurrency(p.sale_price)})`
  ).join('');

  row.innerHTML = `
    <select class="form-control" style="min-height:40px; font-size:13px;" onchange="updateOrderBuilderTotal()">
      ${productOptions}
    </select>
    <input type="number" class="form-control" style="min-height:40px; font-size:13px;" value="1" min="1" step="1" oninput="updateOrderBuilderTotal()">
    <button type="button" class="btn btn-danger btn-sm" style="min-height:40px; width:36px; padding:0;" onclick="removeOrderItemRow(${rowIndex})">&times;</button>
  `;

  container.appendChild(row);
  AppState.orderItemsBuilder.push(row);
  updateOrderBuilderTotal();
}

function removeOrderItemRow(index) {
  const row = document.getElementById(`order-item-row-${index}`);
  if (row) row.remove();
  updateOrderBuilderTotal();
}

function updateOrderBuilderTotal() {
  let total = 0;
  const rows = document.querySelectorAll('#order-items-builder .order-item-row');
  rows.forEach(r => {
    const sel = r.querySelector('select');
    const input = r.querySelector('input');
    const selectedOpt = sel.options[sel.selectedIndex];
    if (selectedOpt) {
      const price = parseFloat(selectedOpt.dataset.price) || 0;
      const qty = parseFloat(input.value) || 1;
      total += (price * qty);
    }
  });

  document.getElementById('order-builder-total').textContent = UI.formatCurrency(total);
}

async function submitNewOrder(e) {
  e.preventDefault();
  const customerId = document.getElementById('order-customer-select').value;
  if (!customerId) {
    UI.showToast('Por favor busca y selecciona un cliente para el pedido.', 'warning');
    UI.focusSearchableSelect('order-customer-select');
    return;
  }
  const deliveryDate = document.getElementById('order-delivery-date').value;
  const deliveryTime = document.getElementById('order-delivery-time').value;
  const deliveryType = document.getElementById('order-delivery-type').value;
  const deliveryAddress = document.getElementById('order-delivery-address').value;
  const notes = document.getElementById('order-notes').value;
  const saleType = document.getElementById('order-sale-type')?.value || 'VENTA_DIRECTA';
  const assocSel = document.getElementById('order-association-select');
  const assocId = (saleType === 'ASOCIACION' && assocSel && assocSel.value) ? assocSel.value : null;

  if (saleType === 'ASOCIACION' && !assocId && (AppState.associations || []).length > 0) {
    UI.showToast('Por favor selecciona la asociación para este pedido.', 'warning');
    if (assocSel) assocSel.focus();
    return;
  }

  const assocObj = assocId ? (AppState.associations || []).find(a => String(a.id) === String(assocId)) : null;

  const initialPayAmount = parseFloat(document.getElementById('order-initial-pay-amount').value) || 0;
  const initialPayMethod = document.getElementById('order-initial-pay-method').value;
  const deductNow = false;

  const items = [];
  const rows = document.querySelectorAll('#order-items-builder .order-item-row');
  rows.forEach(r => {
    const sel = r.querySelector('select');
    const input = r.querySelector('input');
    const prodId = parseInt(sel.value);
    const qty = parseFloat(input.value) || 1;
    if (prodId && qty > 0) {
      items.push({ product_id: prodId, quantity: qty });
    }
  });

  if (items.length === 0) {
    UI.showToast('Debe agregar al menos un producto al pedido', 'error');
    return;
  }

  const payload = {
    customer_id: customerId,
    delivery_date: deliveryDate,
    delivery_time: deliveryTime,
    delivery_type: deliveryType,
    delivery_address: deliveryAddress,
    notes: notes,
    sale_type: saleType,
    association_id: assocId ? Number(assocId) : null,
    association_name: assocObj ? assocObj.name : '',
    association_commission_pct: assocObj ? parseFloat(assocObj.commission_pct) : null,
    items: items,
    initial_payment: initialPayAmount > 0 ? {
      amount: initialPayAmount,
      payment_method: initialPayMethod,
      reference: 'Anticipo al crear pedido'
    } : null,
    deduct_inventory_now: deductNow
  };

  const submitBtn = e.target ? e.target.querySelector('button[type="submit"]') : null;

  try {
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="ti ti-loader"></i> Guardando Pedido...';
    }

    const created = await API.createOrder(payload);
    UI.closeModal('modal-order');
    UI.showToast(`¡Pedido #${created.order_number} registrado con éxito!`, 'success');

    // Refrescar vistas inmediatamente
    Promise.all([refreshCustomersState(), refreshAssociationsState()]).finally(() => {
      if (AppState.currentView === 'dashboard') loadDashboard();
      else if (AppState.currentView === 'orders') loadOrders();
      else if (AppState.currentView === 'customers') {
        renderCustomersList();
        renderAssociationsList();
        if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
      }
    });
  } catch (err) {
    UI.showToast(err.message, 'error');
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = '<i class="ti ti-check"></i> Guardar y Confirmar Pedido';
    }
  }
}

// --- Modal de Pagos / Abonos ---
async function openPaymentModal(orderId) {
  let order = AppState.orders.find(o => String(o.id) === String(orderId));
  if (!order) {
    try {
      order = await API.getOrder(orderId);
    } catch (e) {
      console.error('Error al obtener pedido para abono:', e);
      return;
    }
  }
  if (!order) return;

  document.getElementById('pay-order-id').value = order.id;
  document.getElementById('pay-order-info').textContent = `Pedido: #${order.order_number} - ${order.customer_name}`;
  document.getElementById('pay-order-pending-balance').textContent = UI.formatCurrency(order.pending_balance);
  document.getElementById('pay-amount-input').value = order.pending_balance;
  document.getElementById('pay-reference-input').value = '';

  UI.openModal('modal-payment');
}

async function submitPayment(e) {
  e.preventDefault();
  const orderId = document.getElementById('pay-order-id').value;
  const amount = parseFloat(document.getElementById('pay-amount-input').value);
  const method = document.getElementById('pay-method-select').value;
  const reference = document.getElementById('pay-reference-input').value;

  try {
    const res = await API.addPayment({
      order_id: orderId,
      amount: amount,
      payment_method: method,
      reference: reference,
      notes: 'Abono registrado desde el portal'
    });

    UI.showToast(res.message, 'success');
    UI.closeModal('modal-payment');
    await refreshCustomersState();

    if (AppState.currentView === 'dashboard') loadDashboard();
    else if (AppState.currentView === 'orders') loadOrders();
    else if (AppState.currentView === 'metrics') {
      await loadMetrics(activeMetricsOptions || 'month');
      const detModal = document.getElementById('modal-product-orders-detail');
      if (detModal && detModal.classList.contains('open') && activeProductDetailId !== null) {
        openProductOrdersDetailModal(activeProductDetailId, true);
      }
    }
    else if (AppState.currentView === 'customers') {
      renderCustomersList();
      if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Ajuste de Stock ---
function openStockAdjustmentModal(ingredientId = null) {
  const select = document.getElementById('adj-ingredient-select');
  select.innerHTML = AppState.ingredients.map(i => 
    `<option value="${i.id}" data-cost="${i.cost_per_unit}" data-stock="${i.current_stock}" data-unit="${i.unit}">${i.name} (Stock: ${i.current_stock} ${i.unit})`
  ).join('');

  if (ingredientId) {
    select.value = ingredientId;
  }

  onAdjustIngredientChange();
  document.getElementById('adj-quantity-input').value = '';
  document.getElementById('adj-ref-input').value = '';
  UI.openModal('modal-adjust-stock');
}

function onAdjustIngredientChange() {
  const select = document.getElementById('adj-ingredient-select');
  const opt = select.options[select.selectedIndex];
  if (opt) {
    document.getElementById('adj-cost-input').value = opt.dataset.cost || '';
  }
}

async function submitStockAdjustment(e) {
  e.preventDefault();
  const ingredientId = document.getElementById('adj-ingredient-select').value;
  const type = document.getElementById('adj-type-select').value;
  const quantity = parseFloat(document.getElementById('adj-quantity-input').value);
  const cost = document.getElementById('adj-cost-input').value;
  const ref = document.getElementById('adj-ref-input').value;

  try {
    const res = await API.adjustStock(ingredientId, {
      type: type,
      quantity: quantity,
      unit_cost: cost ? parseFloat(cost) : undefined,
      reference: ref
    });

    UI.showToast(res.message, 'success');
    UI.closeModal('modal-adjust-stock');
    await refreshInventoryState();

    if (AppState.currentView === 'inventory') renderInventoryList();
    else if (AppState.currentView === 'dashboard') loadDashboard();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Nuevo/Editar Insumo ---
function openNewIngredientModal(fromRecipe = false) {
  document.getElementById('form-new-ingredient').reset();
  document.getElementById('ing-edit-id').value = '';
  const fromRecEl = document.getElementById('ing-from-recipe');
  if (fromRecEl) fromRecEl.value = fromRecipe ? 'true' : 'false';
  document.getElementById('ing-stock-input').value = 0;
  document.getElementById('ing-min-input').value = 0;
  document.getElementById('modal-ingredient-title').innerHTML = '<i class="ti ti-sparkles"></i> Nuevo Insumo para Recetas';
  document.getElementById('btn-save-ingredient').innerHTML = fromRecipe
    ? '<i class="ti ti-check"></i> Guardar y Usar en Receta'
    : '<i class="ti ti-check"></i> Guardar Insumo';
  UI.openModal('modal-new-ingredient');
}

function refreshRecipeIngredientSelects(newlyCreatedId = null) {
  const container = document.getElementById('recipe-items-builder');
  if (!container) return;

  const rows = container.querySelectorAll('.recipe-item-row');
  const buildOptions = (selectedId) => (AppState.ingredients || []).map(i =>
    `<option value="${i.id}" ${selectedId && String(selectedId) === String(i.id) ? 'selected' : ''}>${i.name} (${i.unit})</option>`
  ).join('');

  rows.forEach(r => {
    const sel = r.querySelector('select');
    if (sel) {
      const prevVal = sel.value;
      sel.innerHTML = buildOptions(prevVal);
      if (prevVal) sel.value = prevVal;
    }
  });

  // Si se creó un nuevo insumo desde la receta, agregarlo automáticamente en una nueva fila
  if (newlyCreatedId) {
    addRecipeItemRow(newlyCreatedId, 1);
  }
  updateRecipeCostPreview();
}

async function submitNewIngredient(e) {
  e.preventDefault();
  const editId = document.getElementById('ing-edit-id').value;
  const fromRecipe = document.getElementById('ing-from-recipe')?.value === 'true';
  const name = document.getElementById('ing-name-input').value;
  const category = document.getElementById('ing-category-select').value;
  const unit = document.getElementById('ing-unit-select').value;
  const cost = parseFloat(document.getElementById('ing-cost-input').value) || 0;
  const stock = parseFloat(document.getElementById('ing-stock-input').value) || 0;
  const min = parseFloat(document.getElementById('ing-min-input').value) || 0;

  try {
    let createdIng = null;
    if (editId) {
      await API.updateIngredient(editId, {
        name, category, unit, cost_per_unit: cost, min_stock: min
      });
      UI.showToast('Insumo actualizado con éxito', 'success');
    } else {
      createdIng = await API.createIngredient({
        name, category, unit, cost_per_unit: cost, current_stock: stock, min_stock: min
      });
      UI.showToast(
        fromRecipe ? `Insumo '${name}' creado y agregado a la receta` : `Insumo '${name}' registrado con éxito`,
        'success'
      );
    }

    UI.closeModal('modal-new-ingredient');
    await refreshInventoryState();

    // Si el modal de producto/receta está abierto, actualizar todos los selectores al instante
    const productModal = document.getElementById('modal-new-product');
    if (fromRecipe || (productModal && productModal.classList.contains('open'))) {
      refreshRecipeIngredientSelects(createdIng ? createdIng.id : null);
    }

    // Actualizar catálogo de insumos si está abierto
    renderIngredientsCatalogModal();

    // Si estamos en Recetas y se editó el costo de un insumo, refrescar los costos de recetas
    if (editId && AppState.currentView === 'production') {
      await refreshProductsState();
      loadProductionView();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Nuevo/Editar Producto & Receta ---
function openNewProductModal() {
  document.getElementById('form-new-product').reset();
  document.getElementById('prod-edit-id').value = '';
  document.getElementById('modal-product-title').innerHTML = '<i class="ti ti-cake"></i> Nuevo Producto & Receta';
  document.getElementById('btn-save-product').innerHTML = '<i class="ti ti-check"></i> Registrar Producto y Receta';

  document.getElementById('prod-raw-weight-input').value = '';
  document.getElementById('prod-raw-weight-unit-select').value = 'g';
  updateBatchWeightPreview();

  AppState.recipeItemsBuilder = [];
  document.getElementById('recipe-items-builder').innerHTML = '';
  addRecipeItemRow();
  updateRecipeCostPreview();
  UI.openModal('modal-new-product');
}

function updateBatchWeightPreview() {
  const qty = parseFloat(document.getElementById('prod-yield-qty-input')?.value) || 0;
  const unit = document.getElementById('prod-yield-unit-input')?.value || 'unidad';
  const rawWeight = parseFloat(document.getElementById('prod-raw-weight-input')?.value) || 0;
  const weightUnit = document.getElementById('prod-raw-weight-unit-select')?.value || 'g';
  const previewEl = document.getElementById('prod-batch-weight-preview');
  const textEl = document.getElementById('batch-weight-text');

  if (previewEl && textEl) {
    if (rawWeight > 0 && qty > 0) {
      const totalWeight = Math.round(qty * rawWeight * 100) / 100;
      textEl.textContent = `${totalWeight} ${weightUnit} (${qty} ${unit} × ${rawWeight} ${weightUnit} c/u)`;
      previewEl.style.display = 'block';
    } else {
      previewEl.style.display = 'none';
    }
  }
}

function updateRecipeCostPreview() {
  const previewEl = document.getElementById('recipe-live-summary');
  if (!previewEl) return;

  const yieldQty = parseFloat(document.getElementById('prod-yield-qty-input')?.value) || 1;
  const yieldUnit = document.getElementById('prod-yield-unit-input')?.value || 'unidad';
  const salePrice = parseFloat(document.getElementById('prod-price-input')?.value) || 0;

  const rows = document.querySelectorAll('#recipe-items-builder .recipe-item-row');
  let totalBatchCost = 0;
  let count = 0;

  rows.forEach(r => {
    const sel = r.querySelector('select');
    const input = r.querySelector('input');
    const ingId = parseInt(sel?.value);
    const qty = parseFloat(input?.value) || 0;
    if (ingId && qty > 0) {
      count++;
      const ing = (AppState.ingredients || []).find(i => i.id === ingId);
      if (ing) {
        totalBatchCost += qty * (ing.cost_per_unit || 0);
      }
    }
  });

  if (count === 0 && totalBatchCost === 0) {
    previewEl.style.display = 'none';
    return;
  }

  const effectiveYield = yieldQty > 0 ? yieldQty : 1;
  const unitCost = totalBatchCost / effectiveYield;
  const unitProfit = salePrice - unitCost;
  const marginPct = salePrice > 0 ? ((unitProfit / salePrice) * 100).toFixed(1) : '0';

  previewEl.style.display = 'block';
  previewEl.innerHTML = `
    <div style="font-weight:700; color:var(--primary-950); margin-bottom:6px; display:flex; justify-content:space-between; align-items:center;">
      <span><i class="ti ti-calculator"></i> Estimación de Costos & Margen:</span>
      <span style="font-size:11px; background:var(--primary-100); color:var(--primary-900); padding:2px 8px; border-radius:8px; font-weight:600;">Base: ${effectiveYield} ${yieldUnit}</span>
    </div>
    <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:6px; text-align:center;">
      <div style="background:#fff; padding:6px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
        <div style="font-size:10px; color:var(--cream-600); font-weight:600;">Costo Lote</div>
        <strong style="font-size:12px; color:var(--danger);">${UI.formatCurrency(totalBatchCost)}</strong>
      </div>
      <div style="background:var(--primary-50); padding:6px; border-radius:var(--radius-sm); border:1px solid var(--primary-200);">
        <div style="font-size:10px; color:var(--primary-800); font-weight:700;">Costo / Unidad (÷ ${effectiveYield})</div>
        <strong style="font-size:12px; color:var(--primary-900);">${UI.formatCurrency(unitCost)}</strong>
      </div>
      <div style="background:#fff; padding:6px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
        <div style="font-size:10px; color:var(--cream-600); font-weight:600;">Ganancia / Unid.</div>
        <strong style="font-size:12px; color:${unitProfit >= 0 ? 'var(--primary-800)' : 'var(--danger)'};">${UI.formatCurrency(unitProfit)}</strong>
      </div>
      <div style="background:#fff; padding:6px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
        <div style="font-size:10px; color:var(--cream-600); font-weight:600;">Margen</div>
        <strong style="font-size:12px; color:${unitProfit >= 0 ? 'var(--primary-800)' : 'var(--danger)'};">${marginPct}%</strong>
      </div>
    </div>
  `;
}

function addRecipeItemRow(preselectedIngredientId = null, preselectedQty = 0.1) {
  const container = document.getElementById('recipe-items-builder');
  const index = AppState.recipeItemsBuilder.length;

  const row = document.createElement('div');
  row.className = 'recipe-item-row';
  row.id = `recipe-row-${index}`;
  row.style.cssText = 'display:grid; grid-template-columns: 1fr 90px 36px; gap:8px; align-items:center;';

  const options = AppState.ingredients.map(i => 
    `<option value="${i.id}" ${preselectedIngredientId && preselectedIngredientId == i.id ? 'selected' : ''}>${i.name} (${i.unit})`
  ).join('');

  row.innerHTML = `
    <select class="form-control" style="min-height:40px; font-size:13px;" onchange="updateRecipeCostPreview()">${options}</select>
    <input type="number" class="form-control" style="min-height:40px; font-size:13px;" placeholder="Cant." step="any" value="${preselectedQty}" oninput="updateRecipeCostPreview()">
    <button type="button" class="btn btn-danger btn-sm" style="min-height:40px; width:36px; padding:0;" onclick="document.getElementById('recipe-row-${index}').remove(); updateRecipeCostPreview();">&times;</button>
  `;

  container.appendChild(row);
  AppState.recipeItemsBuilder.push(row);
  updateRecipeCostPreview();
}

async function submitNewProduct(e) {
  e.preventDefault();
  const editId = document.getElementById('prod-edit-id').value;
  const name = document.getElementById('prod-name-input').value;
  const category = document.getElementById('prod-category-select').value;
  const price = parseFloat(document.getElementById('prod-price-input').value) || 0;
  const yieldQty = parseFloat(document.getElementById('prod-yield-qty-input').value) || 1;
  const yieldUnit = document.getElementById('prod-yield-unit-input').value || 'unidad';
  const rawWeight = parseFloat(document.getElementById('prod-raw-weight-input').value) || 0;
  const rawWeightUnit = document.getElementById('prod-raw-weight-unit-select').value || 'g';
  const desc = document.getElementById('prod-desc-input').value;

  const recipe = [];
  const rows = document.querySelectorAll('#recipe-items-builder .recipe-item-row');
  rows.forEach(r => {
    const sel = r.querySelector('select');
    const input = r.querySelector('input');
    const ingId = parseInt(sel.value);
    const qty = parseFloat(input.value) || 0;
    if (ingId && qty > 0) {
      recipe.push({ ingredient_id: ingId, quantity: qty });
    }
  });

  try {
    if (editId) {
      await API.updateProduct(editId, {
        name, category, sale_price: price, yield_quantity: yieldQty, yield_unit: yieldUnit, raw_weight: rawWeight, raw_weight_unit: rawWeightUnit, description: desc
      });
      await API.saveRecipe(editId, recipe);
      UI.showToast('Producto y receta actualizados con éxito', 'success');
    } else {
      await API.createProduct({
        name, category, sale_price: price, yield_quantity: yieldQty, yield_unit: yieldUnit, raw_weight: rawWeight, raw_weight_unit: rawWeightUnit, description: desc, recipe
      });
      UI.showToast('Producto y receta guardados con éxito', 'success');
    }

    UI.closeModal('modal-new-product');
    await refreshProductsState();
    loadProductionView();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Nuevo/Editar Cliente ---
function openNewCustomerModal(selectForOrder = false) {
  document.getElementById('form-new-customer').reset();
  document.getElementById('cust-edit-id').value = '';
  document.getElementById('modal-customer-title').innerHTML = '<i class="ti ti-user-plus"></i> Registrar Cliente';
  document.getElementById('btn-save-customer').innerHTML = '<i class="ti ti-check"></i> Guardar Cliente';
  document.getElementById('form-new-customer').dataset.selectForOrder = selectForOrder ? 'true' : 'false';

  populateAssociationSelects();
  const typeSel = document.getElementById('cust-client-type-select');
  const assocSel = document.getElementById('cust-association-select');
  const assocNameEl = document.getElementById('cust-association-name-input');
  const assocPctEl = document.getElementById('cust-association-pct-input');
  if (typeSel) typeSel.value = 'VENTA_DIRECTA';
  if (assocSel) assocSel.value = '';
  if (assocNameEl) assocNameEl.value = '';
  if (assocPctEl) {
    assocPctEl.value = '';
    assocPctEl.placeholder = `Defecto: ${getDefaultAssociationPct()}%`;
  }
  toggleCustomerAssociationFields();

  UI.openModal('modal-new-customer');
}

async function submitNewCustomer(e) {
  e.preventDefault();
  const editId = document.getElementById('cust-edit-id').value;
  const name = document.getElementById('cust-name-input').value;
  const phone = document.getElementById('cust-phone-input').value;
  const email = document.getElementById('cust-email-input').value;
  const address = document.getElementById('cust-address-input').value;
  const notes = document.getElementById('cust-notes-input').value;
  const clientType = document.getElementById('cust-client-type-select')?.value || 'VENTA_DIRECTA';
  const assocSel = document.getElementById('cust-association-select');
  const associationId = (clientType === 'ASOCIACION' && assocSel && assocSel.value) ? Number(assocSel.value) : null;
  const selectedAssoc = associationId ? (AppState.associations || []).find(a => String(a.id) === String(associationId)) : null;
  const associationName = clientType === 'ASOCIACION'
    ? (selectedAssoc ? selectedAssoc.name : (document.getElementById('cust-association-name-input')?.value || ''))
    : '';
  const associationPctRaw = document.getElementById('cust-association-pct-input')?.value;
  const associationCommissionPct = (clientType === 'ASOCIACION' && associationPctRaw !== '' && associationPctRaw !== undefined)
    ? parseFloat(associationPctRaw)
    : null;
  const selectForOrder = document.getElementById('form-new-customer').dataset.selectForOrder === 'true';

  const payload = {
    name,
    phone,
    email,
    address,
    notes,
    client_type: clientType,
    association_id: associationId,
    association_name: associationName,
    association_commission_pct: associationCommissionPct
  };

  try {
    if (editId) {
      await API.updateCustomer(editId, payload);
      UI.showToast('Cliente actualizado con éxito', 'success');
    } else {
      const created = await API.createCustomer(payload);
      UI.showToast('Cliente registrado con éxito', 'success');

      if (selectForOrder) {
        const custSelect = document.getElementById('order-customer-select');
        custSelect.innerHTML += buildCustomerOptionHtml(created);
        custSelect.value = String(created.id);
        UI.syncSearchableSelect('order-customer-select');
      }
    }

    UI.closeModal('modal-new-customer');
    await Promise.all([refreshAssociationsState(), refreshCustomersState()]);
    populateOrdersCustomerFilter();
    populateCustomerStatusSelect();
    populateAssociationSelects();

    if (AppState.currentView === 'customers') {
      renderCustomersList();
      renderAssociationsList();
      if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    }
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Recibo / Ticket ---
async function openTicketModal(orderId) {
  try {
    const [order] = await Promise.all([API.getOrder(orderId), UI.ensureLogoDataUrl()]);
    AppState.activeTicketOrder = order;

    const itemsHtml = order.items.map(it => `
      <div class="receipt-row">
        <span>${it.quantity}x ${it.product_name}</span>
        <span>${UI.formatCurrency(it.subtotal)}</span>
      </div>
    `).join('');

    const paymentsHtml = order.payments.map(p => `
      <div class="receipt-row" style="font-size:11px; color:#475569;">
        <span>Abono (${p.payment_method})</span>
        <span>-${UI.formatCurrency(p.amount)}</span>
      </div>
    `).join('');

    const s = AppState.settings || {};
    let bName = s.bakery_name || 'DULCE MENTA';
    let bSub = s.bakery_subtitle || 'Panadería & Repostería Artesanal';
    if (!s.bakery_subtitle && bName.includes('—')) {
      const parts = bName.split('—');
      bName = parts[0].trim();
      bSub = parts[1].trim();
    }
    const bPhone = s.phone || '+506 8888-1234';
    const bAddress = s.address || '';
    const bFooter = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros! ✨';

    document.getElementById('ticket-content').innerHTML = `
      <div class="receipt-header">
        ${UI.getLogoImgHtml(64, 'margin:0 auto 8px auto; border-radius:14px;')}
        <h3>${bName.toUpperCase()}</h3>
        <p>${bSub}</p>
        <p>Tel: ${bPhone}</p>
        ${bAddress ? `<p style="font-size:11px; color:#64748b; margin-top:2px;">${bAddress}</p>` : ''}
        <p style="margin-top:4px;"><strong>Pedido: #${order.order_number}</strong></p>
      </div>
      <div class="receipt-row"><strong>Cliente:</strong> <span>${order.customer_name}</span></div>
      <div class="receipt-row"><strong>Entrega:</strong> <span>${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}</span></div>
      <div class="receipt-row"><strong>Tipo:</strong> <span>${order.delivery_type === 'DOMICILIO' ? 'Envío Domicilio' : 'Retiro en Tienda'}</span></div>
      ${order.delivery_address ? `<div class="receipt-row"><strong>Dirección:</strong> <span>${order.delivery_address}</span></div>` : ''}
      <hr style="border:none; border-top:1px dashed #cbd5e1; margin:8px 0;">
      ${itemsHtml}
      <div class="receipt-total receipt-row">
        <span>TOTAL:</span>
        <span>${UI.formatCurrency(order.total_amount)}</span>
      </div>
      ${paymentsHtml}
      <div class="receipt-row" style="font-weight:700; color:${order.pending_balance > 0 ? '#b91c1c' : '#059669'}; margin-top:4px;">
        <span>SALDO PENDIENTE:</span>
        <span>${UI.formatCurrency(order.pending_balance)}</span>
      </div>
      ${order.notes ? `<p style="margin-top:8px; font-size:11px; font-style:italic;">Nota: ${order.notes}</p>` : ''}
      <p style="text-align:center; margin-top:12px; font-size:11px;">${bFooter}</p>
    `;

    UI.openModal('modal-ticket');
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// --- Modal de Recibo / Ticket Helpers y Compartir ---
async function getTicketCanvas() {
  await UI.ensureLogoDataUrl();
  const ticket = document.getElementById('ticket-content');
  if (!ticket) return null;
  if (typeof html2canvas === 'undefined') {
    console.warn('html2canvas no está cargado');
    return null;
  }
  return await html2canvas(ticket, {
    scale: 2,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false
  });
}

async function printTicketDocument() {
  await UI.ensureLogoDataUrl();
  const ticketEl = document.getElementById('ticket-content');
  if (!ticketEl) return;
  const orderNum = AppState.activeTicketOrder ? AppState.activeTicketOrder.order_number : '';
  const win = window.open('', '_blank', 'width=440,height=720');
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <title>Comprobante ${orderNum ? '#' + orderNum : ''}</title>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Outfit', sans-serif; margin: 16px auto; max-width: 340px; color: #0f172a; background: #fff; font-size: 13px; }
        .receipt-header { text-align: center; border-bottom: 1px dashed #cbd5e1; padding-bottom: 10px; margin-bottom: 10px; }
        .receipt-header h3 { margin: 0 0 2px 0; font-size: 16px; color: #0f766e; font-weight: 800; }
        .receipt-header p { margin: 2px 0; font-size: 12px; color: #475569; }
        .receipt-row { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; }
        .receipt-total { font-weight: 800; font-size: 15px; border-top: 1px dashed #cbd5e1; padding-top: 6px; margin-top: 6px; }
        @media print { body { margin: 0 auto; } }
      </style>
    </head>
    <body>${ticketEl.innerHTML}</body>
    </html>
  `);
  win.document.close();
  win.focus();
  setTimeout(() => { win.print(); }, 350);
}

async function downloadTicketImage() {
  const order = AppState.activeTicketOrder;
  const orderNum = order ? order.order_number : 'comprobante';
  const btn = document.getElementById('btn-download-ticket');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando...';
  }

  try {
    const canvas = await getTicketCanvas();
    if (!canvas) {
      UI.showToast('Generando comprobante, por favor intenta en unos segundos.', 'info');
      return;
    }
    const link = document.createElement('a');
    link.download = `Comprobante-${orderNum}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    UI.showToast('¡Comprobante descargado como imagen PNG!', 'success');
  } catch (err) {
    console.error('Error generando imagen:', err);
    UI.showToast('Error al generar imagen del comprobante: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function shareTicketEmail() {
  const order = AppState.activeTicketOrder;
  if (!order) return;

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();
  const bFooter = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros! ✨';

  let email = order.customer_email || '';
  if (!email) {
    email = prompt('Introduce el correo electrónico del cliente para enviar el comprobante:', '') || '';
    if (!email) return;
  }

  const btn = document.getElementById('btn-share-email');
  const origHtml = btn ? btn.innerHTML : '';

  // 0. Envío automático con imagen adjunta vía Google Apps Script (Gmail) si está configurado
  if (s.mail_webhook_url && s.mail_webhook_url.trim()) {
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Enviando con adjunto...';
    }
    try {
      const itemsText = order.items.map(it => `  • ${it.quantity}x ${it.product_name} (${UI.formatCurrency(it.subtotal)})`).join('\n');
      const paymentsText = (order.payments || []).map(p => `Abono (${p.payment_method}): -${UI.formatCurrency(p.amount)}`).join('\n');
      const bodyText = `${bName.toUpperCase()}\nComprobante de Pedido #${order.order_number}\nCliente: ${order.customer_name}\nEntrega: ${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}\n--------------------------------------------------\n${itemsText}\n--------------------------------------------------\nTOTAL: ${UI.formatCurrency(order.total_amount)}\n${paymentsText ? paymentsText + '\n' : ''}SALDO PENDIENTE: ${UI.formatCurrency(order.pending_balance)}\n\n${bFooter}`;
      const canvas = await getTicketCanvas();
      const dataUri = canvas ? canvas.toDataURL('image/png') : '';
      const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : '';
      await sendEmailViaWebhook({
        webhookUrl: s.mail_webhook_url.trim(),
        to: email.trim(),
        subject: `Comprobante de Pedido #${order.order_number} — ${bName}`,
        body: bodyText,
        pdfBase64: base64,
        fileName: `Comprobante-${order.order_number}.png`,
        mimeType: 'image/png',
        senderName: bName
      });
      UI.showToast(`¡Comprobante #${order.order_number} enviado con imagen adjunta a ${email}!`, 'success', 5000);
      return;
    } catch (err) {
      console.error('Error enviando comprobante por Gmail/Apps Script:', err);
      UI.showToast('No se pudo enviar por Apps Script: ' + err.message, 'warning', 5000);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  }

  // 1. Envío automático por EmailJS si está configurado
  if (s.emailjs_service_id && s.emailjs_template_id && s.emailjs_public_key && typeof emailjs !== 'undefined') {
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Enviando...';
    }

    try {
      const itemsText = order.items.map(it => `  • ${it.quantity}x ${it.product_name} (${UI.formatCurrency(it.subtotal)})`).join('\n');
      const paymentsText = (order.payments || []).map(p => `Abono (${p.payment_method}): -${UI.formatCurrency(p.amount)}`).join('\n');

      const receiptFormatted = `🥖 ${bName.toUpperCase()}
${s.bakery_subtitle || 'Panadería & Repostería Artesanal'}
${s.phone ? `Tel: ${s.phone}` : ''}
${s.address ? s.address : ''}

==================================================
COMPROBANTE DE PEDIDO: #${order.order_number}
==================================================
Cliente: ${order.customer_name}
Fecha de Entrega: ${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}
Modalidad: ${order.delivery_type === 'DOMICILIO' ? 'Envío a Domicilio' : 'Retiro en Tienda'}
${order.delivery_address ? `Dirección de Entrega: ${order.delivery_address}\n` : ''}
--------------------------------------------------
PRODUCTOS:
${itemsText}
--------------------------------------------------
TOTAL: ${UI.formatCurrency(order.total_amount)}
${paymentsText ? paymentsText + '\n' : ''}SALDO PENDIENTE: ${UI.formatCurrency(order.pending_balance)}
==================================================

${bFooter}`;

      const templateParams = {
        to_email: email.trim(),
        email: email.trim(),
        user_email: email.trim(),
        recipient: email.trim(),
        client_email: email.trim(),
        to_name: order.customer_name,
        user_name: order.customer_name,
        customer_name: order.customer_name,
        order_number: order.order_number,
        delivery_date: `${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}`,
        delivery_type: order.delivery_type === 'DOMICILIO' ? 'Envío a Domicilio' : 'Retiro en Tienda',
        delivery_address: order.delivery_address || 'Retiro en local',
        items_summary: itemsText,
        total_amount: UI.formatCurrency(order.total_amount),
        total_paid: UI.formatCurrency(order.total_paid),
        pending_balance: UI.formatCurrency(order.pending_balance),
        bakery_name: bName,
        footer_message: bFooter,
        message: receiptFormatted
      };

      await emailjs.send(
        s.emailjs_service_id.trim(),
        s.emailjs_template_id.trim(),
        templateParams,
        s.emailjs_public_key.trim()
      );

      UI.showToast(`¡Comprobante enviado exitosamente a ${email}!`, 'success', 5000);
      return;
    } catch (err) {
      console.error('Error enviando con EmailJS:', err);
      const errMsg = err?.text || err?.message || JSON.stringify(err);
      UI.showToast('Error al enviar con EmailJS: ' + errMsg, 'error', 7000);
      return; // Importante: retornar aquí para evitar mostrar el pop-up de credenciales faltantes
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    }
  }

  // 2. Si aún no está configurado EmailJS, avisar y ofrecer configurarlo
  const configNow = confirm(
    `Para que el comprobante con la imagen se envíe 100% automático sin abrir programas, ingresa tus claves de EmailJS en Ajustes.\n\n¿Deseas abrir Ajustes ahora para configurarlo?\n(Si presionas Cancelar, se abrirá tu programa de correo tradicional).`
  );

  if (configNow) {
    UI.closeModal('modal-ticket');
    openSettingsModal();
    return;
  }

  // Fallback con mailto:
  const itemsText = order.items.map(it => `  • ${it.quantity}x ${it.product_name} — ${UI.formatCurrency(it.subtotal)}`).join('\n');
  const subject = `Comprobante de Pedido #${order.order_number} — ${bName}`;
  const body = `Hola ${order.customer_name},\n\nTe enviamos el comprobante de tu pedido en ${bName}:\n\nPedido #${order.order_number}\nFecha de Entrega: ${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}\nTotal: ${UI.formatCurrency(order.total_amount)}\nSaldo: ${UI.formatCurrency(order.pending_balance)}\n\n${itemsText}\n\n${bFooter}`;
  window.open(`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`, '_blank');
}

async function shareTicketWhatsApp() {
  const order = AppState.activeTicketOrder;
  if (!order || !order.customer_phone) {
    UI.showToast('El cliente no tiene un teléfono registrado para WhatsApp', 'info');
    return;
  }

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();
  const bFooter = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros! ✨';

  const cleanPhone = order.customer_phone.replace(/[^0-9]/g, '');
  const itemsText = order.items.map(it => `  • ${it.quantity}x ${it.product_name} (${UI.formatCurrency(it.subtotal)})`).join('\n');

  const text = `Hola ${order.customer_name}, te enviamos el comprobante de tu pedido en *${bName}* 🥖

🧾 *Pedido:* #${order.order_number}
📅 *Fecha de Entrega:* ${UI.formatDate(order.delivery_date)} ${order.delivery_time || ''}
🛵 *Modalidad:* ${order.delivery_type === 'DOMICILIO' ? 'Envío a Domicilio' : 'Retiro en Tienda'}${order.delivery_address ? `\n📍 *Dirección:* ${order.delivery_address}` : ''}

🛒 *Detalle de Productos:*
${itemsText}

💰 *TOTAL:* ${UI.formatCurrency(order.total_amount)}
💵 *Abonado:* ${UI.formatCurrency(order.total_paid)}
⚠️ *SALDO PENDIENTE:* ${UI.formatCurrency(order.pending_balance)}

${bFooter}`;

  // Intentar compartir automáticamente el archivo de imagen con Web Share API (Móviles Android, iPhone, Windows 11 App)
  try {
    const canvas = await getTicketCanvas();
    if (canvas) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (blob) {
        const imageFile = new File([blob], `Comprobante-${order.order_number}.png`, { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [imageFile] })) {
          try {
            await navigator.share({
              files: [imageFile],
              title: `Comprobante de Pedido #${order.order_number}`,
              text: text
            });
            UI.showToast('¡Comprobante compartido con la imagen adjunta!', 'success');
            return;
          } catch (shareErr) {
            if (shareErr.name === 'AbortError') return; // Cancelado por usuario
          }
        }

        // Si no soporta Web Share API con archivos (Escritorio PC):
        // Copiamos la imagen al portapapeles para pegar con Ctrl+V
        if (navigator.clipboard && window.ClipboardItem) {
          try {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            UI.showToast('¡Imagen copiada al portapapeles! Al abrir WhatsApp presiona Ctrl + V para enviarla', 'success', 5000);
          } catch (clipErr) {
            console.log('Clipboard write falló:', clipErr);
          }
        }
      }
    }
  } catch (e) {
    console.warn('Error al procesar imagen para compartir:', e);
  }

  window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`, '_blank');
}

// ==================== MÓDULO DE COTIZACIONES & FICHA TÉCNICA DE RECETAS ====================
let activeQuotationProduct = null;

async function openRecipeQuotationModal(productId) {
  try {
    const [product] = await Promise.all([API.getProduct(productId), UI.ensureLogoDataUrl()]);
    activeQuotationProduct = product;
    
    document.getElementById('modal-recipe-title').innerHTML = 
      `<i class="ti ti-tools-kitchen-2"></i> ${product.name} — Ficha Técnica & Cotizador`;
    
    const body = document.getElementById('modal-recipe-body');
    const yieldQty = product.yield_quantity || 1;
    const rawWeight = product.raw_weight || 0;
    const rawUnit = product.raw_weight_unit || 'g';
    const totalRaw = product.total_raw_weight || (rawWeight * yieldQty);

    body.innerHTML = `
      <!-- Encabezado y Métricas Técnicas -->
      <div style="background:var(--cream-50); border:1px solid var(--cream-200); border-radius:var(--radius-md); padding:14px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:10px; margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:10px;">
            ${UI.getLogoImgHtml(42, 'border-radius:10px;')}
            <div>
              <span class="badge badge-mint" style="margin-bottom:4px;">${product.category}</span>
              <div style="font-size:13px; color:var(--cream-700);">${product.description || 'Sin descripción adicional.'}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary btn-sm" title="Exportar Ficha Técnica y Cotización a PDF o Imprimir con logo" onclick="openRecipeQuotationReport();">
              <i class="ti ti-file-type-pdf"></i> Ficha PDF
            </button>
            <button type="button" class="btn btn-secondary btn-sm" title="Duplicar esta receta como base" onclick="UI.closeModal('modal-recipe-quotation'); duplicateRecipe('${product.id}');">
              <i class="ti ti-copy"></i> Copiar Receta
            </button>
            <div style="text-align:right;">
              <div style="font-size:11px; text-transform:uppercase; color:var(--cream-500); font-weight:700;">Precio de Venta Sugerido</div>
              <div style="font-size:20px; font-weight:800; color:var(--primary-700);">${UI.formatCurrency(product.sale_price)}</div>
            </div>
          </div>
        </div>

        <div class="stats-grid" style="grid-template-columns: repeat(4, 1fr); gap:8px;">
          <div style="background:#fff; padding:8px 10px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
            <div style="font-size:11px; color:var(--cream-600); font-weight:600;">Rendimiento Base</div>
            <div style="font-size:15px; font-weight:800; color:var(--primary-900);">${yieldQty} ${product.yield_unit}</div>
          </div>
          <div style="background:#fff; padding:8px 10px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
            <div style="font-size:11px; color:var(--cream-600); font-weight:600;">Masa Cruda / Unid.</div>
            <div style="font-size:15px; font-weight:800; color:var(--primary-900);">
              ${rawWeight > 0 ? `${rawWeight} ${rawUnit}` : 'No def.'}
            </div>
            ${totalRaw > 0 ? `<div style="font-size:10px; color:var(--cream-600);">Lote base: ${totalRaw} ${rawUnit}</div>` : ''}
          </div>
          <div style="background:#fff; padding:8px 10px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
            <div style="font-size:11px; color:var(--cream-600); font-weight:600;">Costo Insumos Unitario</div>
            <div style="font-size:15px; font-weight:800; color:var(--danger);">${UI.formatCurrency(product.unit_cost)}</div>
            <div style="font-size:10px; color:var(--cream-600);">Lote completo: ${UI.formatCurrency(product.total_recipe_cost)}</div>
          </div>
          <div style="background:#fff; padding:8px 10px; border-radius:var(--radius-sm); border:1px solid var(--cream-200);">
            <div style="font-size:11px; color:var(--cream-600); font-weight:600;">Ganancia & Margen Unit.</div>
            <div style="font-size:15px; font-weight:800; color:${product.gross_profit >= 0 ? 'var(--primary-800)' : 'var(--danger)'};">
              ${UI.formatCurrency(product.gross_profit)} <span style="font-size:11px; font-weight:600;">(${product.profit_margin_pct}%)</span>
            </div>
            <div style="font-size:10px; color:var(--cream-600);">Ganancia Lote: ${UI.formatCurrency(product.batch_gross_profit !== undefined ? product.batch_gross_profit : (product.gross_profit * yieldQty))}</div>
          </div>
        </div>
      </div>

      <!-- Tabla de Desglose de Insumos: Receta Base vs Por Unidad -->
      <div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <h4 style="margin:0; font-size:14px; font-weight:700; color:var(--primary-950);">
            <i class="ti ti-list-details"></i> Desglose de Ingredientes por Unidad (Base para Cotizaciones)
          </h4>
          <span style="font-size:11px; background:var(--primary-100); color:var(--primary-900); padding:2px 8px; border-radius:10px; font-weight:600;">
            1 ${product.yield_unit}
          </span>
        </div>

        <div style="border:1px solid var(--cream-200); border-radius:var(--radius-md); overflow:hidden; background:#fff;">
          <table style="width:100%; border-collapse:collapse; font-size:12px; text-align:left;">
            <thead>
              <tr style="background:var(--cream-100); color:var(--cream-800); border-bottom:1px solid var(--cream-200);">
                <th style="padding:8px 10px;">Insumo / Materia Prima</th>
                <th style="padding:8px 10px; text-align:center;">Receta Base (${yieldQty} ${product.yield_unit})</th>
                <th style="padding:8px 10px; text-align:center; background:var(--primary-50); color:var(--primary-900); font-weight:700;">Por Unidad (1 ${product.yield_unit})</th>
                <th style="padding:8px 10px; text-align:right;">Costo / Unidad</th>
              </tr>
            </thead>
            <tbody>
              ${(product.recipe && product.recipe.length > 0) ? product.recipe.map(r => `
                <tr style="border-bottom:1px solid var(--cream-100);">
                  <td style="padding:8px 10px;">
                    <strong>${r.ingredient_name}</strong>
                    <div style="font-size:10px; color:var(--cream-500);">${r.ingredient_category}</div>
                  </td>
                  <td style="padding:8px 10px; text-align:center; color:var(--cream-700);">
                    ${r.recipe_quantity} ${r.ingredient_unit}
                  </td>
                  <td style="padding:8px 10px; text-align:center; background:var(--primary-50); font-weight:700; color:var(--primary-900);">
                    ${r.unit_quantity} ${r.ingredient_unit}
                  </td>
                  <td style="padding:8px 10px; text-align:right; font-weight:600; color:var(--cream-800);">
                    ${UI.formatCurrency(r.unit_cost)}
                  </td>
                </tr>
              `).join('') : `
                <tr>
                  <td colspan="4" style="text-align:center; padding:16px; color:var(--cream-500);">
                    Este producto no tiene ingredientes configurados en su receta.
                  </td>
                </tr>
              `}
            </tbody>
            <tfoot>
              <tr style="background:var(--cream-50); font-weight:700; border-top:2px solid var(--cream-300);">
                <td style="padding:8px 10px;" colspan="2">TOTAL MATERIA PRIMA POR UNIDAD:</td>
                <td style="padding:8px 10px; text-align:center; background:var(--primary-100); color:var(--primary-950);">
                  ${rawWeight > 0 ? `${rawWeight} ${rawUnit}` : '1 ' + product.yield_unit}
                </td>
                <td style="padding:8px 10px; text-align:right; color:var(--danger); font-size:13px;">
                  ${UI.formatCurrency(product.unit_cost)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <!-- Cotizador Dinámico de Pedidos -->
      <div style="background:linear-gradient(135deg, var(--primary-900), var(--primary-800)); color:#fff; border-radius:var(--radius-md); padding:16px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
          <div>
            <div style="font-size:15px; font-weight:800; display:flex; align-items:center; gap:6px;">
              <i class="ti ti-calculator"></i> Cotizador Rápido de Encargos
            </div>
            <div style="font-size:11px; opacity:0.85;">Calcula insumos requeridos, peso y precio para clientes</div>
          </div>
          <span class="badge" style="background:rgba(255,255,255,0.2); color:#fff;">Calculado por Unidad</span>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:12px;">
          <label style="font-size:13px; font-weight:600;">Unidades a Cotizar:</label>
          <input type="number" id="quote-qty-input" class="form-control" value="10" min="1" step="1" 
                 style="width:90px; height:36px; text-align:center; font-weight:800; font-size:15px; color:#111;" 
                 oninput="calculateQuotationLive()">
          <div style="display:flex; gap:4px;">
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(1)">1</button>
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(6)">6</button>
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(12)">12</button>
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(25)">25</button>
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(50)">50</button>
            <button type="button" class="btn btn-sm" style="background:rgba(255,255,255,0.25); color:#fff; padding:4px 8px; font-size:11px;" onclick="setQuoteQty(100)">100</button>
          </div>
        </div>

        <!-- Tarjetas de Resultado de Cotización -->
        <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px;">
          <div style="background:rgba(255,255,255,0.12); padding:8px 10px; border-radius:var(--radius-sm);">
            <div style="font-size:10px; opacity:0.8;">Masa Cruda Requerida</div>
            <div id="quote-res-weight" style="font-size:14px; font-weight:800;">—</div>
          </div>
          <div style="background:rgba(255,255,255,0.12); padding:8px 10px; border-radius:var(--radius-sm);">
            <div style="font-size:10px; opacity:0.8;">Costo Total Insumos</div>
            <div id="quote-res-cost" style="font-size:14px; font-weight:800; color:#FCA5A5;">₡0</div>
          </div>
          <div style="background:rgba(255,255,255,0.12); padding:8px 10px; border-radius:var(--radius-sm);">
            <div style="font-size:10px; opacity:0.8;">Precio Sugerido Venta</div>
            <div id="quote-res-total" style="font-size:14px; font-weight:800; color:#A7F3D0;">₡0</div>
          </div>
          <div style="background:rgba(255,255,255,0.12); padding:8px 10px; border-radius:var(--radius-sm);">
            <div style="font-size:10px; opacity:0.8;">Utilidad Estimada</div>
            <div id="quote-res-profit" style="font-size:14px; font-weight:800;">₡0</div>
          </div>
        </div>

        <!-- Botones de Acción de Cotización -->
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn btn-block" style="background:#25D366; color:#fff; font-weight:700;" onclick="copyQuotationWhatsApp()">
            <i class="ti ti-brand-whatsapp"></i> Copiar Cotización WhatsApp
          </button>
          <button type="button" class="btn btn-secondary btn-block" style="background:#fff; color:var(--primary-950); font-weight:700;" onclick="createOrderFromQuotation()">
            <i class="ti ti-plus"></i> Crear Pedido con Esta Cotización
          </button>
        </div>
      </div>
    `;

    calculateQuotationLive();
    UI.openModal('modal-recipe-quotation');
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

function setQuoteQty(n) {
  const input = document.getElementById('quote-qty-input');
  if (input) {
    input.value = n;
    calculateQuotationLive();
  }
}

function calculateQuotationLive() {
  if (!activeQuotationProduct) return;
  const p = activeQuotationProduct;
  const qtyInput = document.getElementById('quote-qty-input');
  const qty = parseFloat(qtyInput?.value) || 0;

  const rawWeight = p.raw_weight || 0;
  const rawUnit = p.raw_weight_unit || 'g';
  const totalWeightNum = qty * rawWeight;
  let weightStr = '—';
  if (rawWeight > 0) {
    if (rawUnit === 'g' && totalWeightNum >= 1000) {
      weightStr = `${(totalWeightNum / 1000).toFixed(2)} kg (${totalWeightNum.toFixed(0)} g)`;
    } else {
      weightStr = `${totalWeightNum.toFixed(1)} ${rawUnit}`;
    }
  }

  const totalCost = qty * (p.unit_cost || 0);
  const totalRevenue = qty * (p.sale_price || 0);
  const profit = totalRevenue - totalCost;
  const marginPct = totalRevenue > 0 ? ((profit / totalRevenue) * 100).toFixed(1) : '0';

  const wEl = document.getElementById('quote-res-weight');
  const cEl = document.getElementById('quote-res-cost');
  const tEl = document.getElementById('quote-res-total');
  const pEl = document.getElementById('quote-res-profit');

  if (wEl) wEl.textContent = weightStr;
  if (cEl) cEl.textContent = UI.formatCurrency(totalCost);
  if (tEl) tEl.textContent = UI.formatCurrency(totalRevenue);
  if (pEl) pEl.textContent = `${UI.formatCurrency(profit)} (${marginPct}%)`;
}

function copyQuotationWhatsApp() {
  if (!activeQuotationProduct) return;
  const p = activeQuotationProduct;
  const qty = parseFloat(document.getElementById('quote-qty-input')?.value) || 1;
  const rawWeight = p.raw_weight || 0;
  const rawUnit = p.raw_weight_unit || 'g';
  const totalCost = qty * (p.unit_cost || 0);
  const totalRevenue = qty * (p.sale_price || 0);
  
  let weightNote = '';
  if (rawWeight > 0) {
    const totalW = qty * rawWeight;
    const wText = (rawUnit === 'g' && totalW >= 1000) ? `${(totalW/1000).toFixed(2)} kg` : `${totalW} ${rawUnit}`;
    weightNote = `\n⚖️ Peso crudo estimado: ${rawWeight} ${rawUnit} por pieza (Total lote: ${wText})`;
  }

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();

  const text = `🥖 *COTIZACIÓN — ${bName.toUpperCase()}*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🧁 *Producto:* ${p.name}
📦 *Cantidad:* ${qty} ${p.yield_unit || 'unidades'}${weightNote}
💰 *Precio Unitario:* ${UI.formatCurrency(p.sale_price)}
💵 *TOTAL COTIZADO:* ${UI.formatCurrency(totalRevenue)}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
✨ *Elaborado con materia prima 100% artesanal.*
📲 Para confirmar tu pedido, respóndenos a este mensaje. ¡Gracias por preferir ${bName}!`;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => {
      UI.showToast('¡Cotización copiada al portapapeles para WhatsApp!', 'success');
    }).catch(() => {
      prompt('Copia el texto de la cotización:', text);
    });
  } else {
    prompt('Copia el texto de la cotización:', text);
  }
}

function createOrderFromQuotation() {
  if (!activeQuotationProduct) return;
  const p = activeQuotationProduct;
  const qty = parseFloat(document.getElementById('quote-qty-input')?.value) || 1;
  
  UI.closeModal('modal-recipe-quotation');
  openNewOrderModal();
  
  // Agregar el producto cotizado a la lista de ítems del pedido
  setTimeout(() => {
    const builder = document.getElementById('order-items-builder');
    if (builder) {
      builder.innerHTML = '';
      AppState.orderItemsBuilder = [];
      addOrderItemRow();
      const firstRow = document.querySelector('#order-items-builder .order-item-row');
      if (firstRow) {
        const prodSelect = firstRow.querySelector('.order-item-product');
        const qtyInput = firstRow.querySelector('.order-item-qty');
        if (prodSelect) {
          prodSelect.value = p.id;
          updateOrderItemPrice(0);
        }
        if (qtyInput) {
          qtyInput.value = qty;
          updateOrderTotals();
        }
      }
    }
  }, 200);
}

// ==================== MÓDULO DE AUTENTICACIÓN Y SESIÓN ====================
function checkAuthSession() {
  try {
    const raw = localStorage.getItem('dulce_menta_session');
    if (!raw) {
      AppState.currentUser = null;
      updateHeaderUserUI();
      const loginForm = document.getElementById('form-login');
      if (loginForm) loginForm.reset();
      UI.openModal('modal-login');
      return false;
    }
    const sessionUser = JSON.parse(raw);
    if (!sessionUser || !sessionUser.id || !sessionUser.username) {
      AppState.currentUser = null;
      updateHeaderUserUI();
      const loginForm = document.getElementById('form-login');
      if (loginForm) loginForm.reset();
      UI.openModal('modal-login');
      return false;
    }

    AppState.currentUser = sessionUser;
    updateHeaderUserUI();
    UI.closeModal('modal-login');
    return true;
  } catch (e) {
    AppState.currentUser = null;
    updateHeaderUserUI();
    const loginForm = document.getElementById('form-login');
    if (loginForm) loginForm.reset();
    UI.openModal('modal-login');
    return false;
  }
}

function updateHeaderUserUI() {
  const container = document.getElementById('header-user-profile');
  const dnavUsers = document.getElementById('dnav-users');
  const bnavUsers = document.getElementById('bnav-users');

  if (!container) return;

  if (AppState.currentUser) {
    container.style.display = 'flex';
    document.getElementById('header-user-name').textContent = AppState.currentUser.name;
    document.getElementById('header-user-role').textContent = AppState.currentUser.role;
    
    // Si no es admin, ocultar pestaña de usuarios
    const isAdmin = AppState.currentUser.role === 'ADMIN';
    if (dnavUsers) dnavUsers.style.display = isAdmin ? 'inline-flex' : 'none';
    if (bnavUsers) bnavUsers.style.display = isAdmin ? 'flex' : 'none';
  } else {
    container.style.display = 'none';
    if (dnavUsers) dnavUsers.style.display = 'none';
    if (bnavUsers) bnavUsers.style.display = 'none';
  }
}

async function submitLogin(e) {
  e.preventDefault();
  const username = document.getElementById('login-username-input').value.trim();
  const password = document.getElementById('login-password-input').value;
  const submitBtn = document.getElementById('btn-login-submit');

  try {
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="ti ti-loader"></i> Verificando...';

    const res = await API.login({ username, password }).catch(() => API.login(username, password));
    const user = res.user || res;

    AppState.currentUser = user;
    localStorage.setItem('dulce_menta_session', JSON.stringify(user));

    updateHeaderUserUI();
    UI.closeModal('modal-login');
    document.getElementById('form-login').reset();
    UI.showToast(res.message || `¡Bienvenido(a), ${user.name}!`, 'success');

    switchView('dashboard');
  } catch (err) {
    UI.showToast(err.message || 'Usuario o contraseña incorrectos', 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.innerHTML = '<i class="ti ti-login"></i> Iniciar Sesión';
  }
}

function logoutUser() {
  if (!confirm('¿Deseas cerrar tu sesión en Dulce Menta?')) return;
  localStorage.removeItem('dulce_menta_session');
  AppState.currentUser = null;
  updateHeaderUserUI();
  UI.openModal('modal-login');
  UI.showToast('Sesión finalizada', 'info');
}

// ==================== MÓDULO DE GESTIÓN DE USUARIOS ====================
async function loadUsers() {
  try {
    AppState.users = await API.getUsers();
    renderUsersList();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

function renderUsersList() {
  const container = document.getElementById('users-list-container');
  if (!container) return;

  if (AppState.users.length === 0) {
    container.innerHTML = '<div style="text-align:center; padding:30px; color:var(--cream-500);">No hay usuarios registrados.</div>';
    return;
  }

  container.innerHTML = AppState.users.map(u => {
    const isMainAdmin = u.username === 'admin';
    const isCurrent = AppState.currentUser && (String(AppState.currentUser.id) === String(u.id));

    return `
      <div class="item-card ${u.status === 'INACTIVO' ? 'alert-border' : ''}">
        <div class="item-card-top">
          <div style="display:flex; align-items:center; gap:10px;">
            <div style="width:42px; height:42px; border-radius:50%; background:var(--primary-100); color:var(--primary-800); display:flex; align-items:center; justify-content:center; font-size:22px; font-weight:700;">
              <i class="ti ti-user"></i>
            </div>
            <div>
              <div class="item-card-title">${u.name} ${isCurrent ? '<span style="font-size:11px; color:var(--primary-600); font-weight:600;">(Tú)</span>' : ''}</div>
              <div class="item-card-meta">
                @${u.username} • ${u.status === 'ACTIVO' ? '<span class="badge badge-success" style="font-size:10px;">Activo</span>' : '<span class="badge badge-danger" style="font-size:10px;">Inactivo</span>'}
              </div>
            </div>
          </div>
          <div>
            ${UI.getUserRoleBadge(u.role)}
          </div>
        </div>

        <div class="item-card-details">
          <div class="detail-pill">Rol: <strong>${u.role}</strong></div>
          <div class="detail-pill">Estado: <strong>${u.status}</strong></div>
          <div class="detail-pill">ID Sistema: <strong>#${u.id}</strong></div>
        </div>

        <div class="item-card-actions">
          <button class="btn btn-secondary btn-sm" onclick="openEditUserModal('${u.id}')">
            <i class="ti ti-edit"></i> Editar
          </button>
          ${!isMainAdmin ? `
            <button class="btn btn-danger btn-sm" title="Eliminar Usuario" onclick="confirmDeleteUser('${u.id}', '${escapeQuotes(u.name)}')">
              <i class="ti ti-trash"></i> Eliminar
            </button>
          ` : '<span style="font-size:11px; color:var(--cream-500); padding:4px 8px;"><i class="ti ti-shield-lock"></i> Cuenta Principal</span>'}
        </div>
      </div>
    `;
  }).join('');
}

function openNewUserModal() {
  document.getElementById('form-user').reset();
  document.getElementById('user-edit-id').value = '';
  document.getElementById('modal-user-title').innerHTML = '<i class="ti ti-user-plus"></i> Nuevo Usuario';
  document.getElementById('user-password-label').innerHTML = 'Contraseña *';
  document.getElementById('user-password-input').required = true;
  document.getElementById('user-password-input').placeholder = 'Contraseña segura...';
  document.getElementById('btn-save-user').innerHTML = '<i class="ti ti-check"></i> Registrar Usuario';
  UI.openModal('modal-user');
}

async function openEditUserModal(userId) {
  let user = AppState.users.find(u => String(u.id) === String(userId));
  if (!user) {
    try {
      user = await API.getUser(userId);
    } catch (e) {
      UI.showToast('Usuario no encontrado', 'error');
      return;
    }
  }

  document.getElementById('form-user').reset();
  document.getElementById('user-edit-id').value = user.id;
  document.getElementById('modal-user-title').innerHTML = `<i class="ti ti-edit"></i> Editar Usuario (@${user.username})`;
  document.getElementById('user-name-input').value = user.name;
  document.getElementById('user-username-input').value = user.username;
  document.getElementById('user-password-label').innerHTML = 'Nueva Contraseña (Opcional)';
  document.getElementById('user-password-input').required = false;
  document.getElementById('user-password-input').placeholder = 'Dejar en blanco para mantener la actual';
  document.getElementById('user-role-select').value = user.role;
  document.getElementById('user-status-select').value = user.status;
  document.getElementById('btn-save-user').innerHTML = '<i class="ti ti-check"></i> Guardar Cambios';

  UI.openModal('modal-user');
}

async function submitUser(e) {
  e.preventDefault();
  const editId = document.getElementById('user-edit-id').value;
  const name = document.getElementById('user-name-input').value.trim();
  const username = document.getElementById('user-username-input').value.trim();
  const password = document.getElementById('user-password-input').value;
  const role = document.getElementById('user-role-select').value;
  const status = document.getElementById('user-status-select').value;

  try {
    if (editId) {
      const payload = { name, username, role, status };
      if (password && password.trim()) payload.password = password.trim();
      await API.updateUser(editId, payload);
      UI.showToast('Usuario actualizado con éxito', 'success');

      if (AppState.currentUser && String(AppState.currentUser.id) === String(editId)) {
        AppState.currentUser.name = name;
        AppState.currentUser.username = username;
        AppState.currentUser.role = role;
        localStorage.setItem('dulce_menta_session', JSON.stringify(AppState.currentUser));
        updateHeaderUserUI();
      }
    } else {
      if (!password || !password.trim()) {
        UI.showToast('La contraseña es obligatoria para nuevos usuarios', 'warning');
        return;
      }
      await API.createUser({ name, username, password: password.trim(), role, status });
      UI.showToast('Usuario creado con éxito', 'success');
    }

    UI.closeModal('modal-user');
    loadUsers();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function confirmDeleteUser(userId, userName) {
  if (!confirm(`¿Estás seguro de eliminar al usuario '${userName}'? Ya no podrá ingresar al sistema.`)) {
    return;
  }

  try {
    const res = await API.deleteUser(userId);
    UI.showToast(res.message || 'Usuario eliminado', 'success');
    loadUsers();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// ==================== CONFIGURACIÓN DEL NEGOCIO & COMPROBANTES ====================
function applySettingsToUI() {
  const s = AppState.settings || {};
  if (s.currency_symbol) UI.currencySymbol = s.currency_symbol;

  let name = s.bakery_name || 'Dulce Menta';
  let subtitle = s.bakery_subtitle || 'Panadería & Repostería';

  if (!s.bakery_subtitle && name.includes('—')) {
    const parts = name.split('—');
    name = parts[0].trim();
    subtitle = parts[1].trim();
  }

  const nameEl = document.getElementById('header-bakery-name');
  if (nameEl) nameEl.textContent = name;

  const subEl = document.getElementById('header-bakery-subtitle');
  if (subEl) subEl.textContent = subtitle;

  const pct = getDefaultAssociationPct();
  const pctLabel = document.getElementById('cust-default-assoc-pct-label');
  if (pctLabel) pctLabel.textContent = `${pct}%`;
  const pctHint = document.getElementById('cust-modal-default-pct-hint');
  if (pctHint) pctHint.textContent = `${pct}%`;

  document.title = `${name} — Sistema de Gestión`;
}

function openSettingsModal() {
  const s = AppState.settings || {};
  let name = s.bakery_name || 'Dulce Menta';
  let subtitle = s.bakery_subtitle || 'Panadería & Repostería Artesanal';

  if (!s.bakery_subtitle && name.includes('—')) {
    const parts = name.split('—');
    name = parts[0].trim();
    subtitle = parts[1].trim();
  }

  const nameInput = document.getElementById('setting-bakery-name');
  const subInput = document.getElementById('setting-bakery-subtitle');
  const phoneInput = document.getElementById('setting-phone');
  const waInput = document.getElementById('setting-whatsapp');
  const addrInput = document.getElementById('setting-address');
  const currInput = document.getElementById('setting-currency');
  const assocInput = document.getElementById('setting-assoc-commission');
  const taxIdInput = document.getElementById('setting-tax-id');
  const invPrefixInput = document.getElementById('setting-invoice-prefix');
  const invNextInput = document.getElementById('setting-invoice-next');
  const footerInput = document.getElementById('setting-receipt-footer');
  const mailWebhookInput = document.getElementById('setting-mail-webhook-url');
  const emailServiceInput = document.getElementById('setting-emailjs-service');
  const emailTemplateInput = document.getElementById('setting-emailjs-template');
  const emailKeyInput = document.getElementById('setting-emailjs-key');
  const emailAttachChk = document.getElementById('setting-emailjs-attach-pdf');

  if (nameInput) nameInput.value = name;
  if (subInput) subInput.value = subtitle;
  if (phoneInput) phoneInput.value = s.phone || '+506 8888-1234';
  if (waInput) waInput.value = s.whatsapp || '50688881234';
  if (addrInput) addrInput.value = s.address || '';
  if (currInput) currInput.value = s.currency_symbol || '₡';
  if (assocInput) assocInput.value = getDefaultAssociationPct();
  if (taxIdInput) taxIdInput.value = s.tax_id || '';
  if (invPrefixInput) invPrefixInput.value = s.invoice_prefix || 'FAC';
  if (invNextInput) invNextInput.value = s.invoice_next_consecutive || '1';
  if (footerInput) footerInput.value = s.receipt_footer || '¡Gracias por endulzar tu día con nosotros! ✨';
  if (mailWebhookInput) mailWebhookInput.value = s.mail_webhook_url || '';
  if (emailServiceInput) emailServiceInput.value = s.emailjs_service_id || '';
  if (emailTemplateInput) emailTemplateInput.value = s.emailjs_template_id || '';
  if (emailKeyInput) emailKeyInput.value = s.emailjs_public_key || '';
  if (emailAttachChk) emailAttachChk.checked = s.emailjs_attach_pdf === 'true' || s.emailjs_attach_pdf === true;

  updateSettingsPreview();
  UI.openModal('modal-settings');
}

function updateSettingsPreview() {
  const name = document.getElementById('setting-bakery-name')?.value || 'Dulce Menta';
  const subtitle = document.getElementById('setting-bakery-subtitle')?.value || 'Panadería & Repostería Artesanal';
  const phone = document.getElementById('setting-phone')?.value || '+506 8888-1234';
  const address = document.getElementById('setting-address')?.value || '';
  const currency = document.getElementById('setting-currency')?.value || '₡';
  const footer = document.getElementById('setting-receipt-footer')?.value || '¡Gracias por endulzar tu día con nosotros! ✨';

  const previewEl = document.getElementById('ticket-live-preview');
  if (!previewEl) return;

  previewEl.innerHTML = `
    <div class="receipt-header" style="margin-bottom:8px; padding-bottom:8px;">
      ${UI.getLogoImgHtml(48, 'margin:0 auto 6px auto; border-radius:10px;')}
      <h3 style="margin-bottom:2px; font-size:14px;">${name.toUpperCase()}</h3>
      <p style="margin:2px 0; font-size:12px;">${subtitle}</p>
      <p style="margin:2px 0; font-size:12px;">Tel: ${phone}</p>
      ${address ? `<p style="font-size:10px; color:#64748b; margin:2px 0;">${address}</p>` : ''}
      <p style="margin-top:4px; font-size:12px;"><strong>Pedido: #PED-2026-0023</strong></p>
    </div>
    <div class="receipt-row" style="font-size:11px;"><span>Cliente:</span> <span>María Rodríguez</span></div>
    <div class="receipt-row" style="font-size:11px;"><span>Entrega:</span> <span>24/10/2026 3:00 PM</span></div>
    <hr style="border:none; border-top:1px dashed #cbd5e1; margin:6px 0;">
    <div class="receipt-row" style="font-size:11px;"><span>1x Queque de Zanahoria</span> <span>${currency}14,000</span></div>
    <div class="receipt-row" style="font-size:11px;"><span>2x Croissant de Mantequilla</span> <span>${currency}3,000</span></div>
    <div class="receipt-row" style="font-size:12px; font-weight:700; margin-top:4px; border-top:1px dashed #cbd5e1; padding-top:4px;">
      <span>TOTAL:</span>
      <span>${currency}17,000</span>
    </div>
    <p style="text-align:center; font-size:10px; color:#64748b; margin-top:10px; border-top:1px dashed #cbd5e1; padding-top:6px;">${footer}</p>
  `;
}

async function submitSettings(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-save-settings');
  const originalHtml = btn ? btn.innerHTML : '';

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Guardando...';
  }

  const assocRaw = document.getElementById('setting-assoc-commission')?.value;
  const assocPct = (assocRaw !== undefined && assocRaw !== '' && !isNaN(parseFloat(assocRaw)))
    ? String(Math.max(0, Math.min(100, parseFloat(assocRaw))))
    : String(getDefaultAssociationPct());

  const payload = {
    bakery_name: document.getElementById('setting-bakery-name').value.trim(),
    bakery_subtitle: document.getElementById('setting-bakery-subtitle').value.trim(),
    phone: document.getElementById('setting-phone').value.trim(),
    whatsapp: document.getElementById('setting-whatsapp').value.trim(),
    address: document.getElementById('setting-address').value.trim(),
    currency_symbol: document.getElementById('setting-currency').value.trim() || '₡',
    association_commission_pct: assocPct,
    tax_id: document.getElementById('setting-tax-id')?.value.trim() || '',
    invoice_prefix: (document.getElementById('setting-invoice-prefix')?.value.trim() || 'FAC').toUpperCase(),
    invoice_next_consecutive: String(Math.max(1, parseInt(document.getElementById('setting-invoice-next')?.value, 10) || 1)),
    receipt_footer: document.getElementById('setting-receipt-footer').value.trim(),
    mail_webhook_url: document.getElementById('setting-mail-webhook-url')?.value.trim() || '',
    emailjs_service_id: document.getElementById('setting-emailjs-service')?.value.trim() || '',
    emailjs_template_id: document.getElementById('setting-emailjs-template')?.value.trim() || '',
    emailjs_public_key: document.getElementById('setting-emailjs-key')?.value.trim() || '',
    emailjs_attach_pdf: document.getElementById('setting-emailjs-attach-pdf')?.checked ? 'true' : 'false'
  };

  try {
    await API.saveSettings(payload);
    AppState.settings = { ...AppState.settings, ...payload };
    applySettingsToUI();
    UI.closeModal('modal-settings');
    await refreshCustomersState();
    if (AppState.currentView === 'customers') {
      renderCustomersList();
      if (activeCustomersSubTab === 'status') loadCustomerStatusReport();
    } else if (AppState.currentView === 'invoicing') {
      loadInvoices();
    }
    UI.showToast('¡Configuración guardada exitosamente!', 'success');
  } catch (err) {
    console.error('Error guardando ajustes:', err);
    UI.showToast('Error al guardar ajustes: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
    }
  }
}


// ==================== MÓDULO DE FACTURACIÓN & CONSECUTIVO ====================
let activeInvoicesPeriod = 'month';
let currentInvoicesList = [];
let activeInvoicePreview = null;
let pendingInvoiceOrders = [];
let pendingInvoiceRecipient = null;

function getInvoiceStatusBadge(status) {
  if (status === 'PAGADA') return '<span class="badge badge-success">🟢 Pagada</span>';
  if (status === 'ABONO_PARCIAL') return '<span class="badge badge-warning">🟡 Abono Parcial</span>';
  if (status === 'ANULADA') return '<span class="badge badge-neutral" style="text-decoration:line-through;">⛔ Anulada</span>';
  return '<span class="badge badge-danger">🔴 Pendiente</span>';
}

function getPaymentMethodLabel(method) {
  const map = {
    SINPE_TRANSFERENCIA: 'SINPE Móvil / Transferencia',
    EFECTIVO: 'Efectivo',
    TARJETA: 'Tarjeta',
    PLANILLA_ASOCIACION: 'Planilla / Asociación',
    OTRO: 'Otro'
  };
  return map[method] || method || 'SINPE Móvil / Transferencia';
}

function getSaleConditionLabel(cond) {
  const map = {
    CONTADO: 'Contado',
    CREDITO: 'Crédito',
    CONTRA_ENTREGA: 'Contra Entrega'
  };
  return map[cond] || cond || 'Contado';
}

async function loadInvoices() {
  const container = document.getElementById('invoices-list-container');
  if (!container) return;

  const typeFilter = document.getElementById('inv-type-filter')?.value || 'all';
  const statusFilter = document.getElementById('inv-status-filter')?.value || 'all';
  const fromEl = document.getElementById('inv-date-from');
  const toEl = document.getElementById('inv-date-to');
  const search = document.getElementById('inv-search-input')?.value?.trim() || '';

  const params = {};
  if (typeFilter !== 'all') params.recipient_type = typeFilter;
  if (statusFilter !== 'all') params.payment_status = statusFilter;
  if (search) params.search = search;

  const from = fromEl ? fromEl.value : '';
  const to = toEl ? toEl.value : '';
  if (from && to) {
    params.start_date = from;
    params.end_date = to;
  } else if (from) {
    params.start_date = from;
  } else if (to) {
    params.end_date = to;
  } else if (activeInvoicesPeriod && activeInvoicesPeriod !== 'all') {
    params.period = activeInvoicesPeriod;
  }

  try {
    const data = await API.getInvoices(params);
    const summary = data.summary || {};
    currentInvoicesList = data.invoices || [];

    const badgeEl = document.getElementById('inv-next-number-badge');
    if (badgeEl && summary.next_invoice_number) badgeEl.textContent = summary.next_invoice_number;

    const statCount = document.getElementById('inv-stat-count');
    const statSub = document.getElementById('inv-stat-sub');
    const statBilled = document.getElementById('inv-stat-billed');
    const statPaid = document.getElementById('inv-stat-paid');
    const statBal = document.getElementById('inv-stat-balance');

    if (statCount) statCount.textContent = summary.total_invoices || 0;
    if (statSub) statSub.textContent = `${summary.active_invoices || 0} activas (${summary.paid_invoices || 0} pagadas)`;
    if (statBilled) statBilled.textContent = UI.formatCurrency(summary.total_billed || 0);
    if (statPaid) statPaid.textContent = UI.formatCurrency(summary.total_paid || 0);
    if (statBal) statBal.textContent = UI.formatCurrency(summary.total_balance_due || 0);

    renderInvoicesList();
  } catch (err) {
    UI.showToast('Error cargando facturas: ' + err.message, 'error');
    container.innerHTML = '<div style="text-align:center; padding:24px; color:var(--danger);">Error al cargar las facturas.</div>';
  }
}

function filterInvoicesPeriod(period) {
  activeInvoicesPeriod = period;
  const fromEl = document.getElementById('inv-date-from');
  const toEl = document.getElementById('inv-date-to');
  const clearBtn = document.getElementById('btn-clear-inv-date');
  if (fromEl) fromEl.value = '';
  if (toEl) toEl.value = '';
  if (clearBtn) clearBtn.style.display = 'none';

  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`inv-period-${p}`);
    if (btn) btn.classList.toggle('active', p === period);
  });
  loadInvoices();
}

function applyInvoicesCustomRange() {
  const from = document.getElementById('inv-date-from')?.value || '';
  const to = document.getElementById('inv-date-to')?.value || '';
  if (!from && !to) {
    clearInvoicesCustomRange();
    return;
  }
  activeInvoicesPeriod = 'custom';
  ['today', 'week', 'month', 'all'].forEach(p => {
    const btn = document.getElementById(`inv-period-${p}`);
    if (btn) btn.classList.remove('active');
  });
  const clearBtn = document.getElementById('btn-clear-inv-date');
  if (clearBtn) clearBtn.style.display = 'inline-block';
  loadInvoices();
}

function clearInvoicesCustomRange() {
  filterInvoicesPeriod('month');
}

function renderInvoicesList() {
  const container = document.getElementById('invoices-list-container');
  if (!container) return;

  if (!currentInvoicesList || currentInvoicesList.length === 0) {
    container.innerHTML = `
      <div style="text-align:center; padding:32px 16px; color:var(--cream-500); background:var(--cream-50); border-radius:var(--radius-md); border:1px dashed var(--cream-300);">
        <i class="ti ti-file-invoice" style="font-size:32px; display:block; margin-bottom:8px; color:var(--cream-400);"></i>
        <div style="font-weight:700; color:var(--cream-700); margin-bottom:4px;">No hay facturas emitidas en este período</div>
        <div style="font-size:12px; margin-bottom:12px;">Genera tu primera factura asociada a pedidos de un cliente de venta directa o de una asociación.</div>
        <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openNewInvoiceModal('CLIENTE')"><i class="ti ti-plus"></i> Nueva Factura Cliente</button>
          <button class="btn btn-accent btn-sm" onclick="openNewInvoiceModal('ASOCIACION')"><i class="ti ti-building-bank"></i> Facturar Asociación</button>
        </div>
      </div>
    `;
    return;
  }

  container.innerHTML = currentInvoicesList.map(inv => {
    const isAssoc = inv.recipient_type === 'ASOCIACION';
    const isAnnulled = inv.payment_status === 'ANULADA';
    const ordersCount = (inv.order_ids || []).length;
    const typeBadge = isAssoc
      ? `<span class="badge badge-info" style="font-size:10px;"><i class="ti ti-building-bank"></i> Asociación${inv.commission_pct ? ` (${inv.commission_pct}%)` : ''}</span>`
      : `<span class="badge badge-neutral" style="font-size:10px;"><i class="ti ti-shopping-bag"></i> Venta Directa</span>`;

    return `
      <div class="item-card" style="${isAnnulled ? 'opacity:0.65;' : ''}">
        <div class="item-card-top">
          <div>
            <div class="item-card-title" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="color:var(--primary-800); font-weight:800;">#${inv.invoice_number}</span>
              <span>${inv.recipient_name}</span>
              ${typeBadge}
            </div>
            <div class="item-card-meta" style="margin-top:3px;">
              📅 Emitida: ${UI.formatDate(inv.issue_date)}
              ${inv.due_date ? ` • Vence: ${UI.formatDate(inv.due_date)}` : ''}
              • ${getSaleConditionLabel(inv.sale_condition)} • ${getPaymentMethodLabel(inv.payment_method)}
              ${ordersCount > 0 ? ` • ${ordersCount} pedido(s)` : ''}
            </div>
          </div>
          ${getInvoiceStatusBadge(inv.payment_status)}
        </div>

        <div class="item-card-details">
          <div class="detail-pill">Subtotal: <strong>${UI.formatCurrency(inv.subtotal)}</strong></div>
          ${isAssoc && (inv.commission_amount || 0) > 0 ? `<div class="detail-pill" style="background:#eff6ff; border-color:#bfdbfe;">Retrib. (${inv.commission_pct}%): <strong style="color:#1d4ed8;">${inv.deduct_commission ? '-' : ''}${UI.formatCurrency(inv.commission_amount)}</strong></div>` : ''}
          <div class="detail-pill">Total Factura: <strong style="font-size:14px;">${UI.formatCurrency(inv.total_amount)}</strong></div>
          <div class="detail-pill">Pagado: <strong style="color:#059669;">${UI.formatCurrency(inv.total_paid)}</strong></div>
          <div class="detail-pill">Saldo: <strong style="color:${!isAnnulled && (inv.balance_due || 0) > 0.01 ? '#dc2626' : '#059669'};">${UI.formatCurrency(inv.balance_due)}</strong></div>
        </div>

        <div class="item-card-actions" style="flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" onclick="openInvoicePreviewModal('${inv.id}')" title="Ver Factura, descargar PDF o enviar por Correo / WhatsApp">
            <i class="ti ti-file-type-pdf"></i> Ver / PDF / Enviar
          </button>
          ${!isAnnulled && inv.payment_status !== 'PAGADA' ? `
            <button class="btn btn-accent btn-sm" onclick="markInvoicePaid('${inv.id}', '${inv.invoice_number}')">
              <i class="ti ti-circle-check"></i> Marcar Pagada
            </button>` : ''}
          ${!isAnnulled ? `
            <button class="btn btn-secondary btn-sm" onclick="annulInvoice('${inv.id}', '${inv.invoice_number}')" title="Anular factura y liberar pedidos asociados">
              <i class="ti ti-ban"></i> Anular
            </button>` : ''}
          <button class="btn btn-danger btn-sm btn-icon" title="Eliminar Factura" onclick="confirmDeleteInvoice('${inv.id}', '${inv.invoice_number}')">
            <i class="ti ti-trash"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function openInvoiceConsecutiveConfig() {
  try {
    const meta = await API.getNextInvoiceNumber();
    const newPrefix = prompt(`Prefijo de numeración para facturas (actual: ${meta.prefix}):`, meta.prefix);
    if (newPrefix === null) return;
    const cleanPrefix = (newPrefix.trim() || 'FAC').toUpperCase();

    const newNext = prompt(`Siguiente número consecutivo (actual: ${meta.next_consecutive}, vista previa: ${cleanPrefix}-${new Date().getFullYear()}-${String(meta.next_consecutive).padStart(4, '0')}):`, String(meta.next_consecutive));
    if (newNext === null) return;
    const num = parseInt(newNext, 10);
    if (isNaN(num) || num < 1) {
      UI.showToast('Ingresa un número consecutivo válido (mayor o igual a 1).', 'warning');
      return;
    }

    const updatedSettings = {
      ...(AppState.settings || {}),
      invoice_prefix: cleanPrefix,
      invoice_next_consecutive: String(num)
    };
    await API.saveSettings(updatedSettings);
    AppState.settings = updatedSettings;
    UI.showToast(`Consecutivo actualizado: próximo ${cleanPrefix}-${new Date().getFullYear()}-${String(num).padStart(4, '0')}`, 'success');
    loadInvoices();
  } catch (err) {
    UI.showToast('Error actualizando consecutivo: ' + err.message, 'error');
  }
}

async function openNewInvoiceModal(mode = 'CLIENTE', preselectOpts = {}) {
  await Promise.all([refreshCustomersState(), refreshAssociationsState()]);

  const form = document.getElementById('form-new-invoice');
  if (form) form.reset();

  // Cargar próximo consecutivo
  try {
    const meta = await API.getNextInvoiceNumber();
    const consEl = document.getElementById('inv-modal-consecutive');
    if (consEl) consEl.textContent = meta.preview_number;
  } catch (e) {}

  // Poblar selectores
  const custSel = document.getElementById('inv-customer-select');
  if (custSel) {
    const sortedC = [...(AppState.customers || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    custSel.innerHTML = '<option value="" data-label="-- Seleccione un Cliente --">-- Seleccione un Cliente --</option>' +
      sortedC.map(c => buildCustomerOptionHtml(c)).join('');
    UI.initSearchableSelect('inv-customer-select', { placeholder: '🔍 Digita nombre, teléfono o asociación del cliente...' });
    custSel.value = '';
    UI.syncSearchableSelect('inv-customer-select');
  }
  const assocSel = document.getElementById('inv-association-select');
  if (assocSel) {
    const sortedA = [...(AppState.associations || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    assocSel.innerHTML = '<option value="">-- Seleccione una Asociación --</option>' +
      sortedA.map(a => `<option value="${a.id}">${a.name} (${a.commission_pct}%)</option>`).join('');
  }

  const today = UI.getLocalToday();
  document.getElementById('inv-issue-date').value = today;
  document.getElementById('inv-due-date').value = '';
  document.getElementById('inv-discount-input').value = 0;
  document.getElementById('inv-tax-pct-input').value = 0;
  document.getElementById('inv-paid-input').value = 0;
  document.getElementById('inv-orders-from').value = '';
  document.getElementById('inv-orders-to').value = '';
  document.getElementById('inv-include-invoiced').checked = Boolean(preselectOpts.includeInvoiced);

  const s = AppState.settings || {};
  document.getElementById('inv-notes-input').value = s.phone
    ? `SINPE Móvil al ${s.phone} • Indicar consecutivo de factura en el detalle`
    : '';

  pendingInvoiceOrders = [];
  pendingInvoiceRecipient = null;
  switchInvoiceRecipientMode(mode, true);

  if (mode === 'CLIENTE' && preselectOpts.customerId && custSel) {
    custSel.value = String(preselectOpts.customerId);
    await loadPendingOrdersForInvoiceModal(preselectOpts.precheckOrderId || null);
  } else if (mode === 'ASOCIACION' && preselectOpts.associationId && assocSel) {
    assocSel.value = String(preselectOpts.associationId);
    await loadPendingOrdersForInvoiceModal(preselectOpts.precheckOrderId || null);
  } else {
    document.getElementById('inv-orders-checklist').innerHTML = '<div style="text-align:center; padding:16px; font-size:12px; color:var(--cream-500);">Selecciona un cliente o asociación para cargar sus pedidos.</div>';
    recalculateInvoicePreviewTotals();
  }

  UI.openModal('modal-new-invoice');
}

async function openInvoiceFromOrder(orderId) {
  try {
    let order = (AppState.orders || []).find(o => String(o.id) === String(orderId));
    if (!order) order = await API.getOrder(orderId);
    if (!order) return;
    if (order.sale_type === 'ASOCIACION') {
      if (!order.association_id) {
        UI.showToast('Este pedido es por asociación y no permite facturación directa al cliente. Asigna la asociación al editar el pedido para emitir la factura general.', 'warning', 6000);
        return;
      }
      UI.showToast(`Abriendo factura general para ${order.association_name || 'la asociación'} con el detalle de sus clientes.`, 'info', 4500);
      await openNewInvoiceModal('ASOCIACION', {
        associationId: order.association_id,
        includeInvoiced: false
      });
    } else {
      await openNewInvoiceModal('CLIENTE', {
        customerId: order.customer_id,
        precheckOrderId: order.id,
        includeInvoiced: true
      });
    }
  } catch (err) {
    UI.showToast('Error preparando factura del pedido: ' + err.message, 'error');
  }
}

async function switchToAssociationInvoiceQuick(assocId) {
  switchInvoiceRecipientMode('ASOCIACION', true);
  const assocSel = document.getElementById('inv-association-select');
  if (assocSel && assocId) {
    assocSel.value = String(assocId);
  }
  await loadPendingOrdersForInvoiceModal(null);
}

function switchInvoiceRecipientMode(mode, skipReload = false) {
  const isAssoc = mode === 'ASOCIACION';
  document.getElementById('inv-recipient-mode').value = mode;
  document.getElementById('inv-mode-CLIENTE')?.classList.toggle('active', !isAssoc);
  document.getElementById('inv-mode-ASOCIACION')?.classList.toggle('active', isAssoc);

  document.getElementById('inv-select-customer-group').style.display = isAssoc ? 'none' : 'block';
  document.getElementById('inv-select-association-group').style.display = isAssoc ? 'block' : 'none';
  document.getElementById('inv-assoc-comm-group').style.display = isAssoc ? 'block' : 'none';
  document.getElementById('inv-deduct-comm-wrapper').style.display = isAssoc ? 'block' : 'none';

  const condEl = document.getElementById('inv-sale-condition');
  const methodEl = document.getElementById('inv-payment-method');
  if (condEl) condEl.value = isAssoc ? 'CREDITO' : 'CONTADO';
  if (methodEl) methodEl.value = isAssoc ? 'PLANILLA_ASOCIACION' : 'SINPE_TRANSFERENCIA';
  onInvoiceSaleConditionChange();

  if (!skipReload) {
    document.getElementById('inv-rec-name').value = '';
    document.getElementById('inv-rec-phone').value = '';
    document.getElementById('inv-rec-email').value = '';
    document.getElementById('inv-rec-address').value = '';
    pendingInvoiceOrders = [];
    loadPendingOrdersForInvoiceModal();
  }
}

function onInvoiceSaleConditionChange() {
  const cond = document.getElementById('inv-sale-condition')?.value || 'CONTADO';
  const dueEl = document.getElementById('inv-due-date');
  if (cond === 'CREDITO' && dueEl && !dueEl.value) {
    const d = new Date();
    d.setDate(d.getDate() + 15);
    dueEl.value = UI.toLocalDateStr(d);
  } else if (cond !== 'CREDITO' && dueEl) {
    dueEl.value = '';
  }
}

async function loadPendingOrdersForInvoiceModal(precheckOrderId = null) {
  const mode = document.getElementById('inv-recipient-mode')?.value || 'CLIENTE';
  const customerId = document.getElementById('inv-customer-select')?.value || '';
  const associationId = document.getElementById('inv-association-select')?.value || '';
  const startDate = document.getElementById('inv-orders-from')?.value || '';
  const endDate = document.getElementById('inv-orders-to')?.value || '';
  const includeInvoiced = document.getElementById('inv-include-invoiced')?.checked ? 'true' : 'false';
  const checklistEl = document.getElementById('inv-orders-checklist');

  if ((mode === 'CLIENTE' && !customerId) || (mode === 'ASOCIACION' && !associationId)) {
    pendingInvoiceOrders = [];
    pendingInvoiceRecipient = null;
    if (checklistEl) checklistEl.innerHTML = '<div style="text-align:center; padding:16px; font-size:12px; color:var(--cream-500);">Selecciona un cliente o asociación para cargar sus pedidos.</div>';
    recalculateInvoicePreviewTotals();
    return;
  }

  const params = { recipient_type: mode, include_invoiced: includeInvoiced };
  if (mode === 'CLIENTE') params.customer_id = customerId;
  else params.association_id = associationId;
  if (startDate) params.start_date = startDate;
  if (endDate) params.end_date = endDate;

  try {
    const res = await API.getPendingOrdersForInvoice(params);
    pendingInvoiceRecipient = res.recipient || null;
    pendingInvoiceOrders = res.orders || [];

    if (pendingInvoiceRecipient) {
      document.getElementById('inv-rec-name').value = pendingInvoiceRecipient.name || '';
      document.getElementById('inv-rec-phone').value = pendingInvoiceRecipient.phone || '';
      document.getElementById('inv-rec-email').value = pendingInvoiceRecipient.email || '';
      document.getElementById('inv-rec-address').value = pendingInvoiceRecipient.address || '';
      if (mode === 'ASOCIACION') {
        document.getElementById('inv-comm-pct-input').value = pendingInvoiceRecipient.commission_pct ?? getDefaultAssociationPct();
      }
    }

    const excludedCount = res.excluded_association_orders_count || 0;
    const excludedAssocs = res.excluded_associations || [];
    let noticeHtml = '';

    if (mode === 'CLIENTE' && excludedCount > 0) {
      const assocBtns = excludedAssocs
        .filter(a => a.id)
        .map(a => `<button type="button" class="btn btn-primary btn-sm" style="min-height:28px; font-size:11px; padding:3px 9px;" onclick="switchToAssociationInvoiceQuick(${a.id})"><i class="ti ti-building-bank"></i> Facturar a ${a.name} (${a.count})</button>`)
        .join(' ');
      noticeHtml = `
        <div style="background:#eff6ff; border:1px solid #93c5fd; border-radius:var(--radius-sm); padding:9px 11px; margin-bottom:6px; font-size:11.5px; color:#1e3a8a;">
          <div style="font-weight:700; display:flex; align-items:center; gap:5px; margin-bottom:3px;">
            <i class="ti ti-info-circle"></i> Facturación directa deshabilitada para ${excludedCount} pedido(s) de asociación
          </div>
          <div style="color:#1e40af; margin-bottom:${assocBtns ? '6px' : '0'};">
            Los pedidos por asociación solo se facturan en la <strong>factura general de la asociación correspondiente</strong> con el detalle de cada cliente.
          </div>
          ${assocBtns ? `<div style="display:flex; gap:6px; flex-wrap:wrap;">${assocBtns}</div>` : ''}
        </div>
      `;
    } else if (mode === 'ASOCIACION' && pendingInvoiceOrders.length > 0) {
      const uniqueClients = new Set(pendingInvoiceOrders.map(o => o.customer_name).filter(Boolean)).size;
      noticeHtml = `
        <div style="background:#f0fdfa; border:1px solid #99f6e4; border-radius:var(--radius-sm); padding:7px 10px; margin-bottom:6px; font-size:11.5px; color:#115e59;">
          <i class="ti ti-building-bank"></i> <strong>Factura General a Asociación:</strong> ${pendingInvoiceOrders.length} pedido(s) de <strong>${uniqueClients} cliente(s)</strong>. El PDF incluirá el detalle por cada cliente.
        </div>
      `;
    }

    if (pendingInvoiceOrders.length === 0) {
      checklistEl.innerHTML = noticeHtml + `<div style="text-align:center; padding:14px; font-size:12px; color:var(--cream-500);">${mode === 'CLIENTE' && excludedCount > 0 ? 'Este cliente no tiene pedidos de Venta Directa pendientes de facturar.' : 'No hay pedidos pendientes de facturar con estos filtros. (Marca "Incluir ya facturados" si deseas volver a facturar alguno).'}</div>`;
    } else {
      checklistEl.innerHTML = noticeHtml + pendingInvoiceOrders.map(o => {
        const checked = precheckOrderId
          ? String(o.id) === String(precheckOrderId)
          : !o.already_invoiced;
        const itemsText = (o.items || []).map(it => `${it.quantity}x ${it.product_name}`).join(', ') || 'Pedido';
        return `
          <label style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; padding:8px 10px; border:1px solid ${o.already_invoiced ? '#fde68a' : 'var(--cream-200)'}; background:${o.already_invoiced ? '#fffbeb' : '#fff'}; border-radius:var(--radius-sm); cursor:pointer; font-size:12px;">
            <div style="display:flex; gap:8px; align-items:flex-start;">
              <input type="checkbox" class="inv-order-checkbox" value="${o.id}" ${checked ? 'checked' : ''} onchange="onInvoiceOrderSelectionChange()" style="margin-top:3px; width:16px; height:16px; accent-color:var(--primary-600);">
              <div>
                <div style="font-weight:700; color:var(--cream-900);">
                  📅 ${UI.formatDate(o.delivery_date)} • #${o.order_number}
                  ${mode === 'ASOCIACION' ? ` • <span style="color:var(--primary-800);">${o.customer_name}</span>` : ''}
                  ${o.sale_type === 'ASOCIACION'
                    ? `<span class="badge badge-info" style="font-size:9px; margin-left:4px;">🏢 ${o.association_name || 'Asociación'}</span>`
                    : `<span class="badge badge-neutral" style="font-size:9px; margin-left:4px;">🛍️ Directa</span>`}
                  ${o.already_invoiced ? `<span class="badge badge-warning" style="font-size:9px; margin-left:4px;">Facturado #${o.invoice_number}</span>` : ''}
                </div>
                <div style="font-size:11px; color:var(--cream-600);">${itemsText}</div>
              </div>
            </div>
            <div style="text-align:right; white-space:nowrap;">
              <div style="font-weight:800; color:var(--primary-950);">${UI.formatCurrency(o.total_amount)}</div>
              <div style="font-size:10px; color:#059669;">Abono: ${UI.formatCurrency(o.total_paid)}</div>
            </div>
          </label>
        `;
      }).join('');
    }

    onInvoiceOrderSelectionChange();
  } catch (err) {
    UI.showToast('Error cargando pedidos: ' + err.message, 'error');
  }
}

function toggleAllInvoiceOrders(checked) {
  document.querySelectorAll('.inv-order-checkbox').forEach(chk => { chk.checked = checked; });
  onInvoiceOrderSelectionChange();
}

function getSelectedInvoiceOrders() {
  const checkedIds = new Set(Array.from(document.querySelectorAll('.inv-order-checkbox:checked')).map(c => String(c.value)));
  return (pendingInvoiceOrders || []).filter(o => checkedIds.has(String(o.id)));
}

function onInvoiceOrderSelectionChange() {
  const selected = getSelectedInvoiceOrders();
  const totalPaidFromOrders = Math.round(selected.reduce((s, o) => s + (parseFloat(o.total_paid) || 0), 0) * 100) / 100;
  const paidEl = document.getElementById('inv-paid-input');
  if (paidEl) paidEl.value = totalPaidFromOrders;
  recalculateInvoicePreviewTotals();
}

function recalculateInvoicePreviewTotals() {
  const box = document.getElementById('inv-live-totals');
  if (!box) return;

  const mode = document.getElementById('inv-recipient-mode')?.value || 'CLIENTE';
  const isAssoc = mode === 'ASOCIACION';
  const selected = getSelectedInvoiceOrders();

  const subtotal = Math.round(selected.reduce((s, o) => s + (parseFloat(o.total_amount) || 0), 0) * 100) / 100;
  const discount = Math.max(0, parseFloat(document.getElementById('inv-discount-input')?.value) || 0);
  const commPct = isAssoc ? Math.max(0, parseFloat(document.getElementById('inv-comm-pct-input')?.value) || 0) : 0;
  const commAmt = isAssoc ? Math.round(subtotal * (commPct / 100) * 100) / 100 : 0;
  const deductComm = isAssoc && Boolean(document.getElementById('inv-deduct-comm-checkbox')?.checked);

  const taxableBase = Math.max(0, subtotal - discount - (deductComm ? commAmt : 0));
  const taxPct = Math.max(0, parseFloat(document.getElementById('inv-tax-pct-input')?.value) || 0);
  const taxAmt = Math.round(taxableBase * (taxPct / 100) * 100) / 100;
  const total = Math.round((taxableBase + taxAmt) * 100) / 100;
  const paid = Math.max(0, parseFloat(document.getElementById('inv-paid-input')?.value) || 0);
  const balance = Math.max(0, Math.round((total - paid) * 100) / 100);

  box.innerHTML = `
    <div style="display:flex; justify-content:space-between; padding:2px 0;">
      <span>Pedidos seleccionados (${selected.length}) — Subtotal:</span>
      <strong>${UI.formatCurrency(subtotal)}</strong>
    </div>
    ${discount > 0 ? `<div style="display:flex; justify-content:space-between; padding:2px 0; color:#b45309;"><span>(-) Descuento:</span><strong>-${UI.formatCurrency(discount)}</strong></div>` : ''}
    ${isAssoc && commAmt > 0 ? `<div style="display:flex; justify-content:space-between; padding:2px 0; color:#1d4ed8;"><span>${deductComm ? '(-)' : 'ℹ'} Retribución Asociación (${commPct}%):</span><strong>${deductComm ? '-' : ''}${UI.formatCurrency(commAmt)}</strong></div>` : ''}
    ${taxPct > 0 ? `<div style="display:flex; justify-content:space-between; padding:2px 0;"><span>(+) IVA (${taxPct}%):</span><strong>${UI.formatCurrency(taxAmt)}</strong></div>` : ''}
    <div style="display:flex; justify-content:space-between; padding:6px 0 4px 0; margin-top:4px; border-top:1px dashed var(--cream-300); font-size:15px; font-weight:800; color:var(--primary-950);">
      <span>TOTAL FACTURA:</span>
      <span>${UI.formatCurrency(total)}</span>
    </div>
    <div style="display:flex; justify-content:space-between; padding:2px 0; color:#059669;">
      <span>Abonos / Pagos Aplicados:</span>
      <strong>${UI.formatCurrency(paid)}</strong>
    </div>
    <div style="display:flex; justify-content:space-between; padding:4px 0 0 0; font-size:14px; font-weight:800; color:${balance > 0.01 ? '#dc2626' : '#059669'};">
      <span>SALDO PENDIENTE A COBRAR:</span>
      <span>${UI.formatCurrency(balance)}</span>
    </div>
  `;
}

async function submitNewInvoice(e) {
  e.preventDefault();
  const mode = document.getElementById('inv-recipient-mode')?.value || 'CLIENTE';
  const isAssoc = mode === 'ASOCIACION';
  const selectedOrders = getSelectedInvoiceOrders();

  if (selectedOrders.length === 0) {
    UI.showToast('Selecciona al menos un pedido para emitir la factura.', 'warning');
    return;
  }

  // Construir líneas detalladas desde los pedidos seleccionados
  const orderedForInvoice = isAssoc
    ? [...selectedOrders].sort((a, b) =>
        (a.customer_name || '').localeCompare(b.customer_name || '') ||
        (a.delivery_date || '').localeCompare(b.delivery_date || '') ||
        (a.id - b.id)
      )
    : selectedOrders;

  const items = [];
  orderedForInvoice.forEach(o => {
    const orderItems = o.items || [];
    if (orderItems.length > 0) {
      orderItems.forEach(it => {
        items.push({
          order_id: o.id,
          order_number: o.order_number,
          delivery_date: o.delivery_date,
          customer_name: o.customer_name || '',
          product_name: it.product_name || 'Producto',
          quantity: parseFloat(it.quantity) || 1,
          unit_price: parseFloat(it.unit_price) || 0,
          subtotal: parseFloat(it.subtotal) || 0
        });
      });
    } else {
      items.push({
        order_id: o.id,
        order_number: o.order_number,
        delivery_date: o.delivery_date,
        customer_name: o.customer_name || '',
        product_name: `Pedido #${o.order_number}`,
        quantity: 1,
        unit_price: parseFloat(o.total_amount) || 0,
        subtotal: parseFloat(o.total_amount) || 0
      });
    }
  });

  const payload = {
    recipient_type: mode,
    customer_id: !isAssoc ? Number(document.getElementById('inv-customer-select').value) : null,
    association_id: isAssoc ? Number(document.getElementById('inv-association-select').value) : null,
    recipient_name: document.getElementById('inv-rec-name').value.trim(),
    recipient_tax_id: document.getElementById('inv-rec-taxid').value.trim(),
    recipient_phone: document.getElementById('inv-rec-phone').value.trim(),
    recipient_email: document.getElementById('inv-rec-email').value.trim(),
    recipient_address: document.getElementById('inv-rec-address').value.trim(),
    issue_date: document.getElementById('inv-issue-date').value,
    due_date: document.getElementById('inv-due-date').value,
    sale_condition: document.getElementById('inv-sale-condition').value,
    payment_method: document.getElementById('inv-payment-method').value,
    discount_amount: parseFloat(document.getElementById('inv-discount-input').value) || 0,
    commission_pct: isAssoc ? (parseFloat(document.getElementById('inv-comm-pct-input').value) || 0) : 0,
    deduct_commission: isAssoc ? Boolean(document.getElementById('inv-deduct-comm-checkbox').checked) : false,
    tax_pct: parseFloat(document.getElementById('inv-tax-pct-input').value) || 0,
    total_paid: parseFloat(document.getElementById('inv-paid-input').value) || 0,
    order_ids: selectedOrders.map(o => o.id),
    items,
    notes: document.getElementById('inv-notes-input').value.trim()
  };

  const btn = document.getElementById('btn-submit-invoice');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Emitiendo...';
  }

  try {
    const created = await API.createInvoice(payload);
    UI.closeModal('modal-new-invoice');
    UI.showToast(`¡Factura #${created.invoice_number} emitida con éxito!`, 'success');
    if (AppState.currentView === 'invoicing') {
      loadInvoices();
    }
    openInvoicePreviewModal(created);
  } catch (err) {
    UI.showToast(err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function markInvoicePaid(invoiceId, invoiceNumber) {
  if (!confirm(`¿Confirmas marcar la factura #${invoiceNumber} como PAGADA en su totalidad?`)) return;
  try {
    const res = await API.updateInvoiceStatus(invoiceId, { payment_status: 'PAGADA' });
    UI.showToast(res.message || 'Factura marcada como pagada', 'success');
    loadInvoices();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function annulInvoice(invoiceId, invoiceNumber) {
  if (!confirm(`¿Deseas ANULAR la factura #${invoiceNumber}? El consecutivo se mantendrá en el historial y los pedidos asociados quedarán disponibles para refacturarse.`)) return;
  try {
    const res = await API.updateInvoiceStatus(invoiceId, { payment_status: 'ANULADA' });
    UI.showToast(res.message || 'Factura anulada', 'success');
    loadInvoices();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

async function confirmDeleteInvoice(invoiceId, invoiceNumber) {
  if (!confirm(`¿Estás seguro de eliminar permanentemente la factura #${invoiceNumber}?`)) return;
  try {
    const res = await API.deleteInvoice(invoiceId);
    UI.showToast(res.message || 'Factura eliminada', 'success');
    loadInvoices();
  } catch (err) {
    UI.showToast(err.message, 'error');
  }
}

// ==================== VISTA PREVIA, PDF, CORREO Y WHATSAPP DE FACTURA ====================
async function openInvoicePreviewModal(invoiceOrId) {
  let inv = invoiceOrId;
  if (typeof invoiceOrId === 'string' || typeof invoiceOrId === 'number') {
    inv = (currentInvoicesList || []).find(x => String(x.id) === String(invoiceOrId));
    if (!inv) {
      try {
        inv = await API.getInvoice(invoiceOrId);
      } catch (err) {
        UI.showToast('Error cargando factura: ' + err.message, 'error');
        return;
      }
    }
  }
  if (!inv) return;
  activeInvoicePreview = inv;

  const titleEl = document.getElementById('modal-invoice-preview-title');
  if (titleEl) titleEl.innerHTML = `<i class="ti ti-file-invoice"></i> Factura #${inv.invoice_number}`;

  await UI.ensureLogoDataUrl();
  renderInvoiceDocument(inv);

  const strip = document.getElementById('invoice-recipient-strip');
  if (strip) {
    strip.innerHTML = `
      <span><strong>${inv.recipient_type === 'ASOCIACION' ? 'Asociación' : 'Cliente'}:</strong> ${inv.recipient_name}</span>
      <span>📧 ${inv.recipient_email ? `<strong>${inv.recipient_email}</strong>` : '<span style="color:#b45309;">Sin correo (se pedirá al enviar)</span>'}</span>
      <span>📱 ${inv.recipient_phone ? `<strong>${inv.recipient_phone}</strong>` : '<span style="color:#b45309;">Sin WhatsApp (se pedirá al enviar)</span>'}</span>
    `;
  }

  UI.openModal('modal-invoice-preview');
}

function renderInvoiceDocument(inv) {
  const el = document.getElementById('invoice-document-content');
  if (!el) return;

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  let bSub = s.bakery_subtitle || 'Panadería & Repostería Artesanal';
  if (!s.bakery_subtitle && bName.includes('—')) {
    const parts = bName.split('—');
    bName = parts[0].trim();
    bSub = parts[1].trim();
  }
  const bTaxId = s.tax_id || '';
  const bPhone = s.phone || '+506 8888-1234';
  const bAddress = s.address || '';
  const bFooter = s.receipt_footer || '¡Gracias por su preferencia!';

  const isAssoc = inv.recipient_type === 'ASOCIACION';
  const isAnnulled = inv.payment_status === 'ANULADA';
  const items = inv.items || [];
  const orderNums = [...new Set(items.map(it => it.order_number).filter(Boolean))];

  // Resumen agrupado por cliente cuando es factura general de Asociación
  let assocClientsSummaryHtml = '';
  if (isAssoc && items.length > 0) {
    const byClient = {};
    items.forEach(it => {
      const cname = it.customer_name || 'Cliente';
      if (!byClient[cname]) byClient[cname] = { name: cname, orders: new Set(), qty: 0, total: 0 };
      if (it.order_number) byClient[cname].orders.add(it.order_number);
      byClient[cname].qty += (parseFloat(it.quantity) || 0);
      byClient[cname].total += (parseFloat(it.subtotal) || 0);
    });
    const clientSummaryRows = Object.values(byClient).sort((a, b) => a.name.localeCompare(b.name));
    if (clientSummaryRows.length > 0) {
      assocClientsSummaryHtml = `
        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:6px; padding:8px 10px; margin-bottom:12px;">
          <div style="font-size:10px; font-weight:800; color:#1e40af; text-transform:uppercase; margin-bottom:5px;">
            Resumen de Pedidos por Cliente (${clientSummaryRows.length} cliente(s))
          </div>
          <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(195px, 1fr)); gap:6px; font-size:11px;">
            ${clientSummaryRows.map(cr => `
              <div style="background:#fff; border:1px solid #dbeafe; border-radius:4px; padding:5px 8px; display:flex; justify-content:space-between; align-items:center; gap:6px;">
                <div>
                  <div style="font-weight:700; color:#0f172a;">${cr.name}</div>
                  <div style="font-size:9.5px; color:#64748b;">${cr.orders.size || 1} ped. • ${cr.qty} und.</div>
                </div>
                <strong style="color:#1e3a8a;">${UI.formatCurrency(Math.round(cr.total * 100) / 100)}</strong>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }
  }

  const statusColor = inv.payment_status === 'PAGADA' ? '#059669'
    : (inv.payment_status === 'ANULADA' ? '#64748b' : '#dc2626');

  el.innerHTML = `
    <div style="position:relative;">
      ${isAnnulled ? `<div style="position:absolute; top:40%; left:50%; transform:translate(-50%,-50%) rotate(-20deg); font-size:54px; font-weight:900; color:rgba(220,38,38,0.18); border:6px solid rgba(220,38,38,0.22); padding:8px 24px; border-radius:12px; pointer-events:none;">ANULADA</div>` : ''}

      <!-- Encabezado Emisor + Consecutivo -->
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; border-bottom:2px solid #0d9488; padding-bottom:12px; margin-bottom:14px;">
        <div style="display:flex; align-items:center; gap:12px;">
          ${UI.getLogoImgHtml(64, 'border-radius:14px;')}
          <div>
            <div style="font-size:21px; font-weight:800; color:#0f766e;">${bName.toUpperCase()}</div>
            <div style="font-size:12px; color:#475569;">${bSub}</div>
            ${bTaxId ? `<div style="font-size:11px; color:#475569; margin-top:2px;"><strong>Cédula:</strong> ${bTaxId}</div>` : ''}
            <div style="font-size:11px; color:#64748b; margin-top:2px;">Tel: ${bPhone}${bAddress ? ' • ' + bAddress : ''}</div>
          </div>
        </div>
        <div style="text-align:right; background:#f8fafc; border:1.5px solid #0d9488; border-radius:8px; padding:10px 14px; min-width:210px;">
          <div style="font-size:10px; font-weight:800; color:#0f766e; text-transform:uppercase; letter-spacing:1px;">FACTURA • CONSECUTIVO</div>
          <div style="font-size:18px; font-weight:900; color:#0f172a; margin:2px 0;">${inv.invoice_number}</div>
          <div style="font-size:11px; color:#475569;"><strong>Fecha Emisión:</strong> ${UI.formatDate(inv.issue_date)}</div>
          ${inv.due_date ? `<div style="font-size:11px; color:#475569;"><strong>Vencimiento:</strong> ${UI.formatDate(inv.due_date)}</div>` : ''}
          <div style="font-size:11px; font-weight:800; color:${statusColor}; margin-top:3px;">ESTADO: ${inv.payment_status}</div>
        </div>
      </div>

      <!-- Receptor & Condiciones -->
      <div style="display:grid; grid-template-columns: 1.3fr 0.7fr; gap:10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px 12px; margin-bottom:14px; font-size:12px;">
        <div>
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Facturado a (${isAssoc ? 'Asociación' : 'Cliente — Venta Directa'})</div>
          <div style="font-size:15px; font-weight:800; color:#0f172a; margin-top:2px;">${inv.recipient_name}</div>
          ${inv.recipient_tax_id ? `<div style="font-size:11px; color:#475569;"><strong>ID / Cédula:</strong> ${inv.recipient_tax_id}</div>` : ''}
          <div style="font-size:11px; color:#475569;">${inv.recipient_phone || 'Sin teléfono'}${inv.recipient_email ? ' • ' + inv.recipient_email : ''}</div>
          ${inv.recipient_address ? `<div style="font-size:11px; color:#64748b;">${inv.recipient_address}</div>` : ''}
        </div>
        <div style="text-align:right;">
          <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Condiciones de Cobro</div>
          <div style="font-size:12px; font-weight:700; color:#0f172a; margin-top:2px;">${getSaleConditionLabel(inv.sale_condition)}</div>
          <div style="font-size:11px; color:#475569;">${getPaymentMethodLabel(inv.payment_method)}</div>
          ${orderNums.length > 0 ? `<div style="font-size:10px; color:#0f766e; margin-top:4px;"><strong>Pedidos:</strong> ${orderNums.slice(0, 5).join(', ')}${orderNums.length > 5 ? ` (+${orderNums.length - 5})` : ''}</div>` : ''}
        </div>
      </div>

      <!-- Resumen por Cliente (solo Factura de Asociación) -->
      ${assocClientsSummaryHtml}

      <!-- Tabla de Detalle de Productos / Pedidos -->
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
        <thead>
          <tr style="background:#0f766e; color:#ffffff;">
            <th style="padding:7px 6px; text-align:left;">Fecha / Pedido</th>
            ${isAssoc ? '<th style="padding:7px 6px; text-align:left;">Cliente</th>' : ''}
            <th style="padding:7px 6px; text-align:left;">Descripción / Producto</th>
            <th style="padding:7px 6px; text-align:center;">Cant.</th>
            <th style="padding:7px 6px; text-align:right;">Precio Unit.</th>
            <th style="padding:7px 6px; text-align:right;">Subtotal</th>
          </tr>
        </thead>
        <tbody>
          ${items.map(it => `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:6px; white-space:nowrap;">${UI.formatDate(it.delivery_date)}<div style="font-size:9px; color:#64748b;">#${it.order_number || ''}</div></td>
              ${isAssoc ? `<td style="padding:6px; font-weight:600;">${it.customer_name || '—'}</td>` : ''}
              <td style="padding:6px;">${it.product_name}</td>
              <td style="padding:6px; text-align:center; font-weight:700;">${it.quantity}</td>
              <td style="padding:6px; text-align:right;">${UI.formatCurrency(it.unit_price)}</td>
              <td style="padding:6px; text-align:right; font-weight:700;">${UI.formatCurrency(it.subtotal)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      <!-- Bloque de Detalles del Cobro -->
      <div style="display:grid; grid-template-columns: 1.15fr 0.85fr; gap:12px; align-items:start;">
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px 12px; font-size:11px; color:#334155;">
          <div style="font-weight:800; color:#0f172a; text-transform:uppercase; font-size:10px; margin-bottom:4px;">Detalles e Instrucciones de Cobro</div>
          <div><strong>Medio de Pago:</strong> ${getPaymentMethodLabel(inv.payment_method)}</div>
          <div><strong>Condición:</strong> ${getSaleConditionLabel(inv.sale_condition)}${inv.due_date ? ` (Vence: ${UI.formatDate(inv.due_date)})` : ''}</div>
          ${inv.notes ? `<div style="margin-top:6px; padding-top:6px; border-top:1px dashed #cbd5e1;">${inv.notes}</div>` : ''}
          ${isAssoc && (inv.commission_amount || 0) > 0 && !inv.deduct_commission ? `<div style="margin-top:6px; color:#1d4ed8;"><strong>Nota Asociación:</strong> Retribución informativa (${inv.commission_pct}%): ${UI.formatCurrency(inv.commission_amount)}.</div>` : ''}
        </div>

        <div style="border:1.5px solid #cbd5e1; border-radius:6px; padding:10px 12px; font-size:12px; background:#fff;">
          <div style="display:flex; justify-content:space-between; padding:3px 0;">
            <span style="color:#475569;">Subtotal:</span>
            <strong>${UI.formatCurrency(inv.subtotal)}</strong>
          </div>
          ${(inv.discount_amount || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; padding:3px 0; color:#b45309;">
              <span>(-) Descuento:</span>
              <strong>-${UI.formatCurrency(inv.discount_amount)}</strong>
            </div>` : ''}
          ${isAssoc && (inv.commission_amount || 0) > 0 && inv.deduct_commission ? `
            <div style="display:flex; justify-content:space-between; padding:3px 0; color:#1d4ed8;">
              <span>(-) Retrib. Asoc. (${inv.commission_pct}%):</span>
              <strong>-${UI.formatCurrency(inv.commission_amount)}</strong>
            </div>` : ''}
          ${(inv.tax_amount || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; padding:3px 0;">
              <span>(+) IVA (${inv.tax_pct}%):</span>
              <strong>${UI.formatCurrency(inv.tax_amount)}</strong>
            </div>` : ''}
          <div style="display:flex; justify-content:space-between; padding:6px 0 4px 0; margin-top:4px; border-top:2px solid #0f766e; font-size:15px; font-weight:900; color:#0f172a;">
            <span>TOTAL FACTURA:</span>
            <span>${UI.formatCurrency(inv.total_amount)}</span>
          </div>
          <div style="display:flex; justify-content:space-between; padding:3px 0; color:#059669;">
            <span>Abonado / Pagado:</span>
            <strong>${UI.formatCurrency(inv.total_paid)}</strong>
          </div>
          <div style="display:flex; justify-content:space-between; padding:5px 6px; margin-top:4px; border-radius:4px; background:${(inv.balance_due || 0) > 0.01 && !isAnnulled ? '#fef2f2' : '#ecfdf5'}; font-size:14px; font-weight:900; color:${(inv.balance_due || 0) > 0.01 && !isAnnulled ? '#dc2626' : '#059669'};">
            <span>SALDO A COBRAR:</span>
            <span>${UI.formatCurrency(inv.balance_due)}</span>
          </div>
        </div>
      </div>

      <div style="margin-top:18px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
        <div>${bFooter}</div>
        <div style="font-size:10px; margin-top:3px;">Factura #${inv.invoice_number} emitida por ${bName} el ${UI.formatDate(inv.issue_date)}</div>
      </div>
    </div>
  `;
}

function buildInvoicePlainText(inv) {
  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();
  const bFooter = s.receipt_footer || '¡Gracias por su preferencia!';
  const isAssoc = inv.recipient_type === 'ASOCIACION';

  const lines = (inv.items || []).map(it =>
    `  • ${UI.formatDate(it.delivery_date)} (#${it.order_number || ''})${isAssoc && it.customer_name ? ` [${it.customer_name}]` : ''}: ${it.quantity}x ${it.product_name} — ${UI.formatCurrency(it.subtotal)}`
  ).join('\n');

  return `FACTURA #${inv.invoice_number} — ${bName.toUpperCase()}
Fecha de Emisión: ${UI.formatDate(inv.issue_date)}${inv.due_date ? `\nFecha de Vencimiento: ${UI.formatDate(inv.due_date)}` : ''}
Facturado a (${isAssoc ? 'Asociación' : 'Cliente'}): ${inv.recipient_name}
Condición: ${getSaleConditionLabel(inv.sale_condition)} | Medio de Pago: ${getPaymentMethodLabel(inv.payment_method)}
--------------------------------------------------
DETALLE:
${lines}
--------------------------------------------------
Subtotal: ${UI.formatCurrency(inv.subtotal)}${(inv.discount_amount || 0) > 0 ? `\nDescuento: -${UI.formatCurrency(inv.discount_amount)}` : ''}${isAssoc && (inv.commission_amount || 0) > 0 ? `\nRetribución Asociación (${inv.commission_pct}%): ${inv.deduct_commission ? '-' : ''}${UI.formatCurrency(inv.commission_amount)}` : ''}${(inv.tax_amount || 0) > 0 ? `\nIVA (${inv.tax_pct}%): ${UI.formatCurrency(inv.tax_amount)}` : ''}
TOTAL FACTURA: ${UI.formatCurrency(inv.total_amount)}
Pagado / Abonado: ${UI.formatCurrency(inv.total_paid)}
SALDO A COBRAR: ${UI.formatCurrency(inv.balance_due)}
Estado: ${inv.payment_status}${inv.notes ? `\n\nDetalles de cobro: ${inv.notes}` : ''}

${bFooter}`;
}

async function generateInvoicePDF() {
  await UI.ensureLogoDataUrl();
  const inv = activeInvoicePreview;
  const contentEl = document.getElementById('invoice-document-content');
  if (!inv || !contentEl) return null;
  if (typeof html2canvas === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) return null;

  const canvas = await html2canvas(contentEl, {
    scale: 2,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false
  });

  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF('p', 'mm', 'letter');
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const usableWidth = pageWidth - margin * 2;
  const usableHeight = pageHeight - margin * 2;

  const imgWidth = usableWidth;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;
  const imgData = canvas.toDataURL('image/jpeg', 0.88);

  let heightLeft = imgHeight;
  let position = margin;

  pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
  heightLeft -= usableHeight;

  while (heightLeft > 1) {
    position = heightLeft - imgHeight + margin;
    pdf.addPage();
    pdf.addImage(imgData, 'JPEG', margin, position, imgWidth, imgHeight);
    heightLeft -= usableHeight;
  }

  const safeName = (inv.recipient_name || 'Cliente').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  const fileName = `Factura-${inv.invoice_number}-${safeName}.pdf`;
  const blob = pdf.output('blob');
  const dataUri = pdf.output('datauristring');
  const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;
  return { pdf, blob, fileName, dataUri, base64 };
}

async function downloadInvoicePDF() {
  const btn = document.getElementById('btn-download-invoice-pdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando PDF...';
  }
  try {
    const res = await generateInvoicePDF();
    if (!res) {
      printInvoiceDocument();
      return;
    }
    res.pdf.save(res.fileName);
    UI.showToast(`¡PDF descargado: ${res.fileName}!`, 'success');
  } catch (err) {
    UI.showToast('Error al generar PDF: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function printInvoiceDocument() {
  await UI.ensureLogoDataUrl();
  const contentEl = document.getElementById('invoice-document-content');
  if (!contentEl) return;
  const win = window.open('', '_blank', 'width=850,height=900');
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <title>Factura ${activeInvoicePreview ? activeInvoicePreview.invoice_number : ''}</title>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800;900&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Outfit', sans-serif; margin: 20px; color: #0f172a; background: #fff; }
        @media print { body { margin: 0; } }
      </style>
    </head>
    <body>${contentEl.innerHTML}</body>
    </html>
  `);
  win.document.close();
  win.focus();
  setTimeout(() => { win.print(); }, 350);
}

async function shareInvoiceEmail() {
  const inv = activeInvoicePreview;
  if (!inv) return;

  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  if (bName.includes('—')) bName = bName.split('—')[0].trim();

  let email = inv.recipient_email || '';
  if (!email) {
    email = prompt('Introduce el correo electrónico para enviar la factura:', '') || '';
    if (!email.trim()) return;
  }

  const subject = `Factura #${inv.invoice_number} — ${inv.recipient_name} — ${bName}`;
  const plainText = buildInvoicePlainText(inv);
  const btn = document.getElementById('btn-share-invoice-email');
  const origHtml = btn ? btn.innerHTML : '';

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando PDF...';
  }

  try {
    const pdfRes = await generateInvoicePDF();
    await sendDocumentEmailWithAttachment({
      to: email.trim(),
      recipientName: inv.recipient_name,
      subject,
      plainText,
      pdfRes,
      docLabel: `Factura #${inv.invoice_number}`,
      btn,
      extraEmailJsParams: {
        order_number: inv.invoice_number,
        invoice_number: inv.invoice_number,
        order_id: inv.invoice_number,
        delivery_date: UI.formatDate(inv.issue_date),
        total_amount: UI.formatCurrency(inv.total_amount),
        total_paid: UI.formatCurrency(inv.total_paid),
        pending_balance: UI.formatCurrency(inv.balance_due)
      }
    });
  } catch (err) {
    console.error('Error enviando factura con PDF:', err);
    UI.showToast('Error al preparar el correo de la factura: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function shareInvoiceWhatsApp() {
  const inv = activeInvoicePreview;
  if (!inv) return;

  let phone = inv.recipient_phone || '';
  if (!phone) {
    phone = prompt('Introduce el número de WhatsApp para enviar la factura (ej: +506 8888-0000):', '') || '';
    if (!phone.trim()) return;
  }

  const cleanPhone = phone.replace(/[^0-9]/g, '');
  if (!cleanPhone) {
    UI.showToast('Número de WhatsApp inválido.', 'warning');
    return;
  }

  const plainText = buildInvoicePlainText(inv);
  const btn = document.getElementById('btn-share-invoice-whatsapp');
  const origHtml = btn ? btn.innerHTML : '';

  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Preparando PDF...';
  }

  try {
    const pdfRes = await generateInvoicePDF();
    if (pdfRes) {
      const pdfFile = new File([pdfRes.blob], pdfRes.fileName, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        try {
          await navigator.share({
            files: [pdfFile],
            title: `Factura #${inv.invoice_number}`,
            text: plainText
          });
          UI.showToast('¡Factura PDF compartida!', 'success');
          return;
        } catch (shareErr) {
          if (shareErr.name === 'AbortError') return;
        }
      }
      pdfRes.pdf.save(pdfRes.fileName);
      UI.showToast(`PDF descargado (${pdfRes.fileName}). Adjúntalo en el chat de WhatsApp que se abrió.`, 'success', 6000);
    }
  } catch (e) {
    console.warn('Error preparando PDF de factura para WhatsApp:', e);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(plainText)}`, '_blank');
}

// ==================== MÓDULO DE REPORTES PDF / IMPRESIÓN CON LOGO ====================
let activeGenericReportMeta = { title: 'Reporte', fileName: 'Reporte-Dulce-Menta.pdf' };

function getBakeryBrandInfo() {
  const s = AppState.settings || {};
  let bName = s.bakery_name || 'Dulce Menta';
  let bSub = s.bakery_subtitle || 'Panadería & Repostería Artesanal';
  if (!s.bakery_subtitle && bName.includes('—')) {
    const parts = bName.split('—');
    bName = parts[0].trim();
    bSub = parts[1].trim();
  }
  return {
    name: bName,
    subtitle: bSub,
    phone: s.phone || '+506 8888-1234',
    address: s.address || '',
    taxId: s.tax_id || '',
    footer: s.receipt_footer || '¡Gracias por su preferencia!'
  };
}

function buildBrandDocumentHeaderHtml(docTitle, metaLines = [], accentColor = '#0f766e') {
  const b = getBakeryBrandInfo();
  return `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; border-bottom:2px solid #0d9488; padding-bottom:12px; margin-bottom:14px;">
      <div style="display:flex; align-items:center; gap:12px;">
        ${UI.getLogoImgHtml(60, 'border-radius:14px;')}
        <div>
          <div style="font-size:20px; font-weight:800; color:#0f766e;">${b.name.toUpperCase()}</div>
          <div style="font-size:12px; color:#475569;">${b.subtitle}</div>
          ${b.taxId ? `<div style="font-size:11px; color:#475569; margin-top:1px;"><strong>Cédula:</strong> ${b.taxId}</div>` : ''}
          <div style="font-size:11px; color:#64748b; margin-top:2px;">Tel: ${b.phone}${b.address ? ' • ' + b.address : ''}</div>
        </div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:14px; font-weight:800; color:${accentColor}; letter-spacing:0.4px;">${docTitle}</div>
        ${metaLines.map(line => `<div style="font-size:11px; color:#475569; margin-top:2px;">${line}</div>`).join('')}
      </div>
    </div>
  `;
}

function getMetricsPeriodLabel(opts) {
  if (!opts) return 'Este Mes';
  if (opts.start_date && opts.end_date) {
    return opts.start_date === opts.end_date
      ? UI.formatDate(opts.start_date)
      : `${UI.formatDate(opts.start_date)} al ${UI.formatDate(opts.end_date)}`;
  }
  const map = { today: 'Hoy', week: 'Últimos 7 Días', month: 'Este Mes', all: 'Histórico Total' };
  return map[opts.period] || 'Este Mes';
}

async function openFinancialReportModal() {
  await UI.ensureLogoDataUrl();
  if (!lastMetricsData) {
    await loadMetrics(activeMetricsOptions || 'month');
  }
  const data = lastMetricsData;
  if (!data) {
    UI.showToast('No hay datos financieros cargados para generar el reporte.', 'warning');
    return;
  }

  const b = getBakeryBrandInfo();
  const issuedDate = UI.formatDate(UI.getLocalToday());
  const periodLabel = getMetricsPeriodLabel(activeMetricsOptions);
  const sum = data.summary || {};
  const topProds = data.top_products || [];
  const prodStatus = data.products_order_status || [];
  const ingList = data.ingredients_consumed || [];
  const recList = data.recipes_consumed || [];

  const totalIngCost = ingList.reduce((acc, it) => acc + (parseFloat(it.total_cost) || 0), 0);

  const recipesHtml = recList.length > 0 ? recList.map(r => {
    const uStr = r.yield_unit || 'unds';
    const rCost = (r.ingredients || []).reduce((acc, i) => acc + (parseFloat(i.total_cost) || 0), 0);
    return `
      <div style="border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; overflow:hidden;">
        <div style="background:#f8fafc; padding:7px 10px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; font-size:11px;">
          <div><strong>${r.product_name}</strong> — <span style="color:#0369a1; font-weight:700;">${r.total_units_sold} ${uStr}</span> (${r.orders_count || 1} pedido(s))</div>
          <div style="font-weight:800; color:#0f766e;">Insumos: ${UI.formatCurrency(rCost)}</div>
        </div>
        ${(r.ingredients && r.ingredients.length > 0) ? `
          <table style="width:100%; border-collapse:collapse; font-size:10px;">
            <thead>
              <tr style="background:#ffffff; border-bottom:1px solid #e2e8f0; color:#475569;">
                <th style="padding:5px 8px; text-align:left;">Ingrediente</th>
                <th style="padding:5px 8px; text-align:center;">Cantidad Usada</th>
                <th style="padding:5px 8px; text-align:right;">Costo Total</th>
              </tr>
            </thead>
            <tbody>
              ${r.ingredients.map(i => `
                <tr style="border-bottom:1px solid #f1f5f9;">
                  <td style="padding:4px 8px;">${i.ingredient_name}</td>
                  <td style="padding:4px 8px; text-align:center; font-weight:700;">${i.total_used} ${i.ingredient_unit}</td>
                  <td style="padding:4px 8px; text-align:right;">${UI.formatCurrency(i.total_cost)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        ` : ''}
      </div>
    `;
  }).join('') : '';

  const el = document.getElementById('report-document-content');
  el.innerHTML = `
    ${buildBrandDocumentHeaderHtml('REPORTE FINANCIERO & PRODUCCIÓN', [
      `<strong>Período:</strong> ${periodLabel}`,
      `<strong>Emitido:</strong> ${issuedDate}`
    ])}

    <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
      <div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#065f46; text-transform:uppercase; font-weight:700;">Ingresos Totales</div>
        <div style="font-size:15px; font-weight:800; color:#059669;">${UI.formatCurrency(sum.total_revenue || 0)}</div>
        <div style="font-size:9px; color:#065f46;">${sum.total_orders || 0} pedido(s)</div>
      </div>
      <div style="border:1px solid #fecaca; background:#fef2f2; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#991b1b; text-transform:uppercase; font-weight:700;">Costo Insumos</div>
        <div style="font-size:15px; font-weight:800; color:#dc2626;">${UI.formatCurrency(sum.total_cost || 0)}</div>
        <div style="font-size:9px; color:#991b1b;">Materia prima</div>
      </div>
      <div style="border:1px solid #bfdbfe; background:#eff6ff; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#1e40af; text-transform:uppercase; font-weight:700;">Ganancia Neta</div>
        <div style="font-size:15px; font-weight:800; color:#1d4ed8;">${UI.formatCurrency(sum.net_profit || 0)}</div>
        <div style="font-size:9px; color:#1e40af;">Margen: ${sum.profit_margin_pct || 0}%</div>
      </div>
      <div style="border:1px solid #fed7aa; background:#fff7ed; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#9a3412; text-transform:uppercase; font-weight:700;">Por Cobrar</div>
        <div style="font-size:15px; font-weight:800; color:#c2410c;">${UI.formatCurrency(sum.global_receivables || 0)}</div>
        <div style="font-size:9px; color:#9a3412;">Saldos pendientes</div>
      </div>
    </div>

    ${topProds.length > 0 ? `
      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Productos Más Vendidos
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:6px; text-align:left;"># / Producto</th>
            <th style="padding:6px; text-align:center;">Unidades</th>
            <th style="padding:6px; text-align:right;">Ventas</th>
            <th style="padding:6px; text-align:right;">Ganancia</th>
          </tr>
        </thead>
        <tbody>
          ${topProds.map((tp, idx) => `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:5px 6px;"><strong>#${idx + 1} ${tp.name}</strong></td>
              <td style="padding:5px 6px; text-align:center;">${tp.units_sold}</td>
              <td style="padding:5px 6px; text-align:right; font-weight:600;">${UI.formatCurrency(tp.total_revenue)}</td>
              <td style="padding:5px 6px; text-align:right; color:#059669; font-weight:700;">${UI.formatCurrency(tp.profit)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    ` : ''}

    ${prodStatus.length > 0 ? `
      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Estado de Pedidos por Producto
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:6px; text-align:left;">Producto</th>
            <th style="padding:6px; text-align:center;">Total</th>
            <th style="padding:6px; text-align:center;">Entregados</th>
            <th style="padding:6px; text-align:center;">Pendientes</th>
            <th style="padding:6px; text-align:right;">Ventas</th>
          </tr>
        </thead>
        <tbody>
          ${prodStatus.map(p => `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:5px 6px;"><strong>${p.name}</strong></td>
              <td style="padding:5px 6px; text-align:center;">${p.total_units} ${p.yield_unit || 'und'}</td>
              <td style="padding:5px 6px; text-align:center; color:#059669; font-weight:700;">${p.delivered_units}</td>
              <td style="padding:5px 6px; text-align:center; color:${p.pending_units > 0 ? '#dc2626' : '#059669'}; font-weight:700;">${p.pending_units}</td>
              <td style="padding:5px 6px; text-align:right; font-weight:600;">${UI.formatCurrency(p.total_revenue || 0)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    ` : ''}

    ${ingList.length > 0 ? `
      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Consolidado de Ingredientes Usados (${ingList.length})
      </div>
      <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
        <thead>
          <tr style="background:#f8fafc; border-bottom:2px solid #cbd5e1; color:#334155;">
            <th style="padding:6px; text-align:left;">Ingrediente / Insumo</th>
            <th style="padding:6px; text-align:left;">Categoría</th>
            <th style="padding:6px; text-align:center;">Cantidad Usada</th>
            <th style="padding:6px; text-align:right;">Inversión</th>
          </tr>
        </thead>
        <tbody>
          ${ingList.map(i => `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:5px 6px;"><strong>${i.ingredient_name}</strong></td>
              <td style="padding:5px 6px; color:#64748b;">${i.ingredient_category || '—'}</td>
              <td style="padding:5px 6px; text-align:center; font-weight:700;">${i.total_used} ${i.ingredient_unit}</td>
              <td style="padding:5px 6px; text-align:right; font-weight:700;">${UI.formatCurrency(i.total_cost)}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr style="background:#f8fafc; border-top:2px solid #cbd5e1; font-weight:800;">
            <td colspan="3" style="padding:6px; text-align:right;">Total Materia Prima:</td>
            <td style="padding:6px; text-align:right; color:#0f766e;">${UI.formatCurrency(totalIngCost)}</td>
          </tr>
        </tfoot>
      </table>
    ` : ''}

    ${recipesHtml ? `
      <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
        Desglose por Recetas Vendidas & Insumos Usados
      </div>
      ${recipesHtml}
    ` : ''}

    <div style="margin-top:16px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
      <div>${b.footer}</div>
      <div style="font-size:10px; margin-top:3px;">Reporte generado por ${b.name} el ${issuedDate}</div>
    </div>
  `;

  const todayStr = UI.getLocalToday();
  activeGenericReportMeta = {
    title: `Reporte Financiero — ${periodLabel}`,
    fileName: `Reporte-Financiero-${todayStr}.pdf`
  };
  document.getElementById('modal-report-preview-title').innerHTML = `<i class="ti ti-file-analytics"></i> ${activeGenericReportMeta.title}`;
  UI.openModal('modal-report-preview');
}

async function openInventoryHistoryReportModal() {
  await UI.ensureLogoDataUrl();
  const b = getBakeryBrandInfo();
  const issuedDate = UI.formatDate(UI.getLocalToday());
  const isRecipesActive = document.getElementById('inv-hist-tab-recipes')?.classList.contains('active');

  let bodyHtml = '';
  let docTitle = '';
  let periodLabel = '';
  let filePrefix = 'Reporte-Consumo';

  if (isRecipesActive) {
    docTitle = 'REPORTE HISTÓRICO POR RECETAS VENDIDAS';
    filePrefix = 'Reporte-Recetas-Insumos';
    const fromVal = document.getElementById('inv-hist-rec-date-from')?.value;
    const toVal = document.getElementById('inv-hist-rec-date-to')?.value;
    periodLabel = (fromVal || toVal)
      ? `${UI.formatDate(fromVal || toVal)} al ${UI.formatDate(toVal || fromVal)}`
      : getMetricsPeriodLabel({ period: activeInvHistRecipesPeriod });

    const list = currentInvHistRecipes || [];
    bodyHtml = list.length > 0 ? list.map(r => {
      const uStr = r.yield_unit || 'unds';
      const rCost = (r.ingredients || []).reduce((acc, i) => acc + (parseFloat(i.total_cost) || 0), 0);
      return `
        <div style="border:1px solid #cbd5e1; border-radius:6px; margin-bottom:10px; overflow:hidden;">
          <div style="background:#f8fafc; padding:8px 10px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; font-size:12px;">
            <div><strong>${r.product_name}</strong> — <span style="color:#0369a1; font-weight:800;">${r.total_units_sold} ${uStr}</span></div>
            <div style="font-weight:800; color:#0f766e;">Total Insumos: ${UI.formatCurrency(rCost)}</div>
          </div>
          <table style="width:100%; border-collapse:collapse; font-size:11px;">
            <thead>
              <tr style="background:#ffffff; border-bottom:1px solid #cbd5e1; color:#475569;">
                <th style="padding:5px 8px; text-align:left;">Ingrediente</th>
                <th style="padding:5px 8px; text-align:left;">Categoría</th>
                <th style="padding:5px 8px; text-align:center;">Cantidad Usada</th>
                <th style="padding:5px 8px; text-align:right;">Total</th>
              </tr>
            </thead>
            <tbody>
              ${(r.ingredients || []).map(i => `
                <tr style="border-bottom:1px solid #f1f5f9;">
                  <td style="padding:5px 8px; font-weight:600;">${i.ingredient_name}</td>
                  <td style="padding:5px 8px; color:#64748b;">${i.ingredient_category || '—'}</td>
                  <td style="padding:5px 8px; text-align:center; font-weight:700;">${i.total_used} ${i.ingredient_unit}</td>
                  <td style="padding:5px 8px; text-align:right; font-weight:700;">${UI.formatCurrency(i.total_cost)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }).join('') : '<div style="text-align:center; padding:24px; color:#64748b;">Sin recetas registradas en este período.</div>';
  } else {
    docTitle = 'REPORTE HISTÓRICO DE INSUMOS USADOS';
    filePrefix = 'Reporte-Insumos-Usados';
    const fromVal = document.getElementById('inv-hist-date-from')?.value;
    const toVal = document.getElementById('inv-hist-date-to')?.value;
    periodLabel = (fromVal || toVal)
      ? `${UI.formatDate(fromVal || toVal)} al ${UI.formatDate(toVal || fromVal)}`
      : getMetricsPeriodLabel({ period: activeInvHistPeriod });

    const list = currentInvHistConsumption || [];
    const totalCost = list.reduce((acc, it) => acc + (parseFloat(it.total_cost) || 0), 0);
    bodyHtml = `
      <table style="width:100%; border-collapse:collapse; font-size:11px;">
        <thead>
          <tr style="background:#0f766e; color:#ffffff;">
            <th style="padding:7px 8px; text-align:left;">Insumo</th>
            <th style="padding:7px 8px; text-align:left;">Categoría</th>
            <th style="padding:7px 8px; text-align:center;">Cantidad Usada</th>
            <th style="padding:7px 8px; text-align:right;">Costo Unit.</th>
            <th style="padding:7px 8px; text-align:right;">Total Consumido</th>
          </tr>
        </thead>
        <tbody>
          ${list.length > 0 ? list.map(i => `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:6px 8px; font-weight:700;">${i.ingredient_name}</td>
              <td style="padding:6px 8px; color:#64748b;">${i.ingredient_category || '—'}</td>
              <td style="padding:6px 8px; text-align:center; font-weight:700;">${i.total_used} ${i.ingredient_unit}</td>
              <td style="padding:6px 8px; text-align:right;">${UI.formatCurrency(i.cost_per_unit)}/${i.ingredient_unit}</td>
              <td style="padding:6px 8px; text-align:right; font-weight:700;">${UI.formatCurrency(i.total_cost)}</td>
            </tr>
          `).join('') : '<tr><td colspan="5" style="padding:18px; text-align:center; color:#64748b;">Sin consumo registrado.</td></tr>'}
        </tbody>
        <tfoot>
          <tr style="background:#f8fafc; border-top:2px solid #cbd5e1; font-weight:800;">
            <td colspan="4" style="padding:8px; text-align:right;">Total Invertido en Insumos:</td>
            <td style="padding:8px; text-align:right; color:#0f766e;">${UI.formatCurrency(totalCost)}</td>
          </tr>
        </tfoot>
      </table>
    `;
  }

  document.getElementById('report-document-content').innerHTML = `
    ${buildBrandDocumentHeaderHtml(docTitle, [
      `<strong>Período:</strong> ${periodLabel}`,
      `<strong>Emitido:</strong> ${issuedDate}`
    ])}
    ${bodyHtml}
    <div style="margin-top:16px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
      <div>${b.footer}</div>
      <div style="font-size:10px; margin-top:3px;">Documento generado por ${b.name} el ${issuedDate}</div>
    </div>
  `;

  const todayStr = UI.getLocalToday();
  activeGenericReportMeta = {
    title: `${docTitle} (${periodLabel})`,
    fileName: `${filePrefix}-${todayStr}.pdf`
  };
  document.getElementById('modal-report-preview-title').innerHTML = `<i class="ti ti-file-analytics"></i> ${activeGenericReportMeta.title}`;
  UI.openModal('modal-report-preview');
}

async function openRecipeQuotationReport() {
  const product = activeQuotationProduct;
  if (!product) return;
  await UI.ensureLogoDataUrl();

  const b = getBakeryBrandInfo();
  const issuedDate = UI.formatDate(UI.getLocalToday());
  const qty = Math.max(1, parseFloat(document.getElementById('quote-qty-input')?.value) || 1);
  const yieldQty = product.yield_quantity || 1;
  const rawWeight = product.raw_weight || 0;
  const rawUnit = product.raw_weight_unit || 'g';
  const totalSale = (parseFloat(product.sale_price) || 0) * qty;
  const totalCost = (parseFloat(product.unit_cost) || 0) * qty;
  const totalProfit = totalSale - totalCost;
  const totalWeight = rawWeight > 0 ? (rawWeight * qty) : 0;

  document.getElementById('report-document-content').innerHTML = `
    ${buildBrandDocumentHeaderHtml('FICHA TÉCNICA & COTIZACIÓN', [
      `<strong>Producto:</strong> ${product.name}`,
      `<strong>Emitido:</strong> ${issuedDate}`
    ])}

    <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:10px 12px; margin-bottom:14px; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; font-size:12px;">
      <div>
        <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Receta / Producto</div>
        <div style="font-size:16px; font-weight:800; color:#0f172a;">${product.name}</div>
        <div style="font-size:11px; color:#475569;">Categoría: ${product.category} • Rinde: ${yieldQty} ${product.yield_unit}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Cotización para</div>
        <div style="font-size:18px; font-weight:900; color:#0f766e;">${qty} ${product.yield_unit}</div>
        <div style="font-size:11px; color:#475569;">Precio unitario: <strong>${UI.formatCurrency(product.sale_price)}</strong></div>
      </div>
    </div>

    <div style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-bottom:14px; text-align:center;">
      <div style="border:1px solid #e2e8f0; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#64748b; text-transform:uppercase; font-weight:700;">Masa Requerida</div>
        <div style="font-size:14px; font-weight:800;">${totalWeight > 0 ? `${totalWeight} ${rawUnit}` : '—'}</div>
      </div>
      <div style="border:1px solid #fecaca; background:#fef2f2; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#991b1b; text-transform:uppercase; font-weight:700;">Costo Insumos</div>
        <div style="font-size:14px; font-weight:800; color:#dc2626;">${UI.formatCurrency(totalCost)}</div>
      </div>
      <div style="border:1px solid #a7f3d0; background:#ecfdf5; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#065f46; text-transform:uppercase; font-weight:700;">Total Venta</div>
        <div style="font-size:14px; font-weight:800; color:#059669;">${UI.formatCurrency(totalSale)}</div>
      </div>
      <div style="border:1px solid #bfdbfe; background:#eff6ff; border-radius:6px; padding:8px;">
        <div style="font-size:10px; color:#1e40af; text-transform:uppercase; font-weight:700;">Utilidad Est.</div>
        <div style="font-size:14px; font-weight:800; color:#1d4ed8;">${UI.formatCurrency(totalProfit)}</div>
      </div>
    </div>

    <div style="font-size:12px; font-weight:800; color:#0f172a; text-transform:uppercase; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:4px;">
      Ingredientes Requeridos (${qty} ${product.yield_unit})
    </div>
    <table style="width:100%; border-collapse:collapse; font-size:11px;">
      <thead>
        <tr style="background:#0f766e; color:#ffffff;">
          <th style="padding:7px 8px; text-align:left;">Ingrediente / Insumo</th>
          <th style="padding:7px 8px; text-align:center;">Por 1 ${product.yield_unit}</th>
          <th style="padding:7px 8px; text-align:center;">Para ${qty} ${product.yield_unit}</th>
          <th style="padding:7px 8px; text-align:right;">Costo Total</th>
        </tr>
      </thead>
      <tbody>
        ${(product.recipe && product.recipe.length > 0) ? product.recipe.map(r => {
          const reqQty = Math.round((parseFloat(r.unit_quantity) || 0) * qty * 100) / 100;
          const reqCost = (parseFloat(r.unit_cost) || 0) * qty;
          return `
            <tr style="border-bottom:1px solid #e2e8f0;">
              <td style="padding:6px 8px;"><strong>${r.ingredient_name}</strong></td>
              <td style="padding:6px 8px; text-align:center;">${r.unit_quantity} ${r.ingredient_unit}</td>
              <td style="padding:6px 8px; text-align:center; font-weight:700; color:#0f766e;">${reqQty} ${r.ingredient_unit}</td>
              <td style="padding:6px 8px; text-align:right; font-weight:700;">${UI.formatCurrency(reqCost)}</td>
            </tr>
          `;
        }).join('') : '<tr><td colspan="4" style="padding:16px; text-align:center; color:#64748b;">Sin ingredientes configurados.</td></tr>'}
      </tbody>
    </table>

    <div style="margin-top:16px; padding-top:10px; border-top:1px dashed #cbd5e1; text-align:center; font-size:11px; color:#64748b;">
      <div>${b.footer}</div>
      <div style="font-size:10px; margin-top:3px;">Ficha generada por ${b.name} el ${issuedDate}</div>
    </div>
  `;

  const safeName = (product.name || 'Receta').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-');
  activeGenericReportMeta = {
    title: `Ficha Técnica — ${product.name}`,
    fileName: `Ficha-${safeName}-${qty}und.pdf`
  };
  document.getElementById('modal-report-preview-title').innerHTML = `<i class="ti ti-tools-kitchen-2"></i> ${activeGenericReportMeta.title}`;
  UI.openModal('modal-report-preview');
}

async function downloadGenericReportPDF() {
  await UI.ensureLogoDataUrl();
  const contentEl = document.getElementById('report-document-content');
  if (!contentEl) return;
  if (typeof html2canvas === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) {
    printGenericReport();
    return;
  }

  const btn = document.getElementById('btn-download-report-pdf');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Generando PDF...';
  }
  try {
    const canvas = await html2canvas(contentEl, {
      scale: 2,
      backgroundColor: '#ffffff',
      useCORS: true,
      logging: false
    });
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'letter');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const usableWidth = pageWidth - margin * 2;
    const usableHeight = pageHeight - margin * 2;
    const imgWidth = usableWidth;
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    const imgData = canvas.toDataURL('image/png');

    let heightLeft = imgHeight;
    let position = margin;
    pdf.addImage(imgData, 'PNG', margin, position, imgWidth, imgHeight);
    heightLeft -= usableHeight;
    while (heightLeft > 1) {
      position = heightLeft - imgHeight + margin;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', margin, position, imgWidth, imgHeight);
      heightLeft -= usableHeight;
    }

    const fileName = activeGenericReportMeta.fileName || 'Reporte-Dulce-Menta.pdf';
    pdf.save(fileName);
    UI.showToast(`¡PDF descargado: ${fileName}!`, 'success');
  } catch (err) {
    console.error('Error generando PDF del reporte:', err);
    UI.showToast('Error al generar PDF: ' + err.message, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}

async function printGenericReport() {
  await UI.ensureLogoDataUrl();
  const contentEl = document.getElementById('report-document-content');
  if (!contentEl) return;
  const win = window.open('', '_blank', 'width=880,height=920');
  if (!win) {
    window.print();
    return;
  }
  win.document.write(`
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="UTF-8">
      <title>${activeGenericReportMeta.title || 'Reporte — Dulce Menta'}</title>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;600;700;800;900&display=swap" rel="stylesheet">
      <style>
        body { font-family: 'Outfit', sans-serif; margin: 20px; color: #0f172a; background: #fff; }
        @media print { body { margin: 0; } }
      </style>
    </head>
    <body>${contentEl.innerHTML}</body>
    </html>
  `);
  win.document.close();
  win.focus();
  setTimeout(() => { win.print(); }, 350);
}

// ==================== ENVÍO DE CORREOS CON PDF ADJUNTO (GMAIL APPS SCRIPT / EMAILJS / NATIVO) ====================
const APPS_SCRIPT_MAIL_CODE = `// Código gratuito de Google Apps Script para enviar Facturas, Estados de Cuenta y Tickets con PDF adjunto
// Pegar en https://script.google.com -> Implementar -> Aplicación web (Ejecutar como: Yo | Acceso: Cualquier usuario)

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, service: 'Dulce Menta Mail Bridge' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var data = JSON.parse(e.postData.contents);
    var attachments = [];
    if (data.pdfBase64 && data.fileName) {
      var raw = data.pdfBase64.indexOf(',') >= 0 ? data.pdfBase64.split(',')[1] : data.pdfBase64;
      var mime = data.mimeType || 'application/pdf';
      var decoded = Utilities.base64Decode(raw);
      attachments.push(Utilities.newBlob(decoded, mime, data.fileName));
    }
    var options = {
      name: data.senderName || 'Dulce Menta',
      attachments: attachments
    };
    if (data.htmlBody) options.htmlBody = data.htmlBody;
    GmailApp.sendEmail(data.to, data.subject, data.body || '', options);
    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: err.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}`;

function toggleMailWebhookHelp() {
  const box = document.getElementById('mail-webhook-help-box');
  if (!box) return;
  box.style.display = box.style.display === 'none' ? 'block' : 'none';
}

async function copyAppsScriptMailCode() {
  try {
    await navigator.clipboard.writeText(APPS_SCRIPT_MAIL_CODE);
    UI.showToast('¡Código de Google Apps Script copiado! Pégalo en script.google.com', 'success', 5000);
    const box = document.getElementById('mail-webhook-help-box');
    if (box) box.style.display = 'block';
  } catch (err) {
    prompt('Copia este código y pégalo en script.google.com:', APPS_SCRIPT_MAIL_CODE);
  }
}

function buildStyledEmailHtmlBody(subject, plainText, fileName, bakeryName) {
  const safeText = String(plainText || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 620px; margin: 0 auto; color: #0f172a; background: #f8fafc; padding: 18px; border-radius: 10px; border: 1px solid #e2e8f0;">
      <div style="background: #0f766e; color: #ffffff; padding: 14px 18px; border-radius: 8px 8px 0 0;">
        <div style="font-size: 18px; font-weight: 800;">${bakeryName}</div>
        <div style="font-size: 12px; opacity: 0.9; margin-top: 2px;">${subject}</div>
      </div>
      <div style="background: #ffffff; padding: 16px 18px; border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 8px 8px; font-size: 13px; line-height: 1.55;">
        ${fileName ? `<div style="background:#f0fdfa; border:1px solid #99f6e4; color:#115e59; padding:8px 12px; border-radius:6px; font-size:12px; margin-bottom:12px;">📎 <strong>Documento PDF adjunto:</strong> ${fileName}</div>` : ''}
        <div>${safeText}</div>
      </div>
    </div>
  `;
}

async function sendEmailViaWebhook({ webhookUrl, to, subject, body, htmlBody, pdfBase64, fileName, mimeType = 'application/pdf', senderName = 'Dulce Menta' }) {
  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      to,
      subject,
      body,
      htmlBody: htmlBody || buildStyledEmailHtmlBody(subject, body, fileName, senderName),
      pdfBase64,
      fileName,
      mimeType,
      senderName
    })
  });
  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch (_) {}
  if (!response.ok) {
    throw new Error((parsed && parsed.error) || `HTTP ${response.status}`);
  }
  if (parsed && parsed.ok === false) {
    throw new Error(parsed.error || 'Error interno en Google Apps Script');
  }
  return parsed || { ok: true };
}

async function sendDocumentEmailWithAttachment({
  to,
  recipientName,
  subject,
  plainText,
  pdfRes,
  docLabel = 'Documento',
  btn = null,
  extraEmailJsParams = {}
}) {
  const s = AppState.settings || {};
  const b = getBakeryBrandInfo();
  const webhookUrl = (s.mail_webhook_url || '').trim();
  const emailJsAttachEnabled = s.emailjs_attach_pdf === 'true' || s.emailjs_attach_pdf === true;

  // 1. PRIORIDAD 1: Google Apps Script (Gmail propio — 100% gratis, adjunta el PDF real automáticamente)
  if (webhookUrl) {
    if (btn) btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Enviando PDF...';
    try {
      await sendEmailViaWebhook({
        webhookUrl,
        to,
        subject,
        body: plainText,
        pdfBase64: pdfRes ? pdfRes.base64 : '',
        fileName: pdfRes ? pdfRes.fileName : '',
        mimeType: 'application/pdf',
        senderName: b.name
      });
      UI.showToast(`¡${docLabel} enviado con PDF adjunto a ${to}!`, 'success', 5500);
      return true;
    } catch (err) {
      console.error('Error enviando correo con PDF vía Apps Script:', err);
      UI.showToast('Error al enviar por Gmail/Apps Script: ' + err.message + '. Usando método alternativo con PDF...', 'warning', 6000);
    }
  }

  // 2. PRIORIDAD 2: EmailJS con Variable Attachment (solo si el usuario activó plan de pago EmailJS)
  if (emailJsAttachEnabled && s.emailjs_service_id && s.emailjs_template_id && s.emailjs_public_key && typeof emailjs !== 'undefined') {
    if (btn) btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Enviando PDF...';
    try {
      const templateParams = {
        to_email: to,
        email: to,
        user_email: to,
        recipient: to,
        client_email: to,
        to_name: recipientName,
        user_name: recipientName,
        customer_name: recipientName,
        subject,
        bakery_name: b.name,
        footer_message: b.footer,
        message: plainText,
        file_name: pdfRes ? pdfRes.fileName : '',
        pdf_attachment: pdfRes ? pdfRes.dataUri : '',
        attachment: pdfRes ? pdfRes.dataUri : '',
        ...extraEmailJsParams
      };
      await emailjs.send(
        s.emailjs_service_id.trim(),
        s.emailjs_template_id.trim(),
        templateParams,
        s.emailjs_public_key.trim()
      );
      UI.showToast(`¡${docLabel} enviado con PDF adjunto vía EmailJS a ${to}!`, 'success', 5500);
      return true;
    } catch (err) {
      console.error('Error EmailJS con adjunto PDF:', err);
      const errMsg = err?.text || err?.message || 'El plan actual de EmailJS no permite adjuntos PDF';
      UI.showToast(`EmailJS rechazó el adjunto PDF (${errMsg}). Preparando PDF para adjuntar...`, 'warning', 6000);
    }
  }

  // 3. PRIORIDAD 3: Compartir nativo con el archivo PDF adjunto (ideal en móvil -> Gmail/Correo)
  //    o descarga automática del PDF + abrir correo (en escritorio).
  //    NOTA: Nunca se envía solo texto por EmailJS gratuito sin el PDF.
  if (pdfRes && pdfRes.blob) {
    const pdfFile = new File([pdfRes.blob], pdfRes.fileName, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
      try {
        await navigator.share({
          files: [pdfFile],
          title: subject,
          text: `Para: ${to}\n\n${plainText}`
        });
        UI.showToast('¡PDF listo para enviar! Para envío 100% automático en 1 clic, configura Gmail/Apps Script (gratis) en Ajustes.', 'success', 6500);
        return true;
      } catch (shareErr) {
        if (shareErr.name === 'AbortError') return false;
      }
    }

    // Escritorio / navegador sin compartir de archivos: descargar el PDF y abrir el cliente de correo
    pdfRes.pdf.save(pdfRes.fileName);
    UI.showToast(
      `PDF descargado (${pdfRes.fileName}) para adjuntar al correo. Tip: configura el enlace gratis de Gmail/Apps Script en Ajustes para adjuntarlo automáticamente.`,
      'info',
      8000
    );
  }

  window.open(`mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainText)}`, '_blank');
  return true;
}

async function testMailWebhook() {
  const url = document.getElementById('setting-mail-webhook-url')?.value.trim();
  if (!url) {
    UI.showToast('Primero pega la URL de tu aplicación web de Google Apps Script (termina en /exec).', 'warning', 5000);
    const box = document.getElementById('mail-webhook-help-box');
    if (box) box.style.display = 'block';
    return;
  }

  const targetEmail = prompt('¿A qué correo electrónico deseas enviar un PDF de prueba?', '') || '';
  if (!targetEmail.trim()) return;

  const btn = document.getElementById('btn-test-mail-webhook');
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="ti ti-loader ti-spin"></i> Enviando...';
  }

  try {
    await UI.ensureLogoDataUrl();
    const b = getBakeryBrandInfo();
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'letter');
    pdf.setFontSize(18);
    pdf.setTextColor(15, 118, 110);
    pdf.text(`${b.name.toUpperCase()} — PRUEBA DE ENVIO PDF`, 15, 25);
    pdf.setFontSize(12);
    pdf.setTextColor(51, 65, 85);
    pdf.text('¡Felicidades! Tu sistema ya adjunta archivos PDF automáticamente por correo.', 15, 40);
    pdf.text(`Fecha de prueba: ${UI.formatDate(UI.getLocalToday())}`, 15, 50);
    const dataUri = pdf.output('datauristring');
    const base64 = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;

    await sendEmailViaWebhook({
      webhookUrl: url,
      to: targetEmail.trim(),
      subject: `Prueba de Envío con PDF Adjunto — ${b.name}`,
      body: `Hola,\n\nEsta es una prueba exitosa desde ${b.name}.\nTus Facturas y Estados de Cuenta ahora llegarán con el archivo PDF adjunto automáticamente.\n\n${b.footer}`,
      pdfBase64: base64,
      fileName: 'Prueba-Dulce-Menta.pdf',
      mimeType: 'application/pdf',
      senderName: b.name
    });
    UI.showToast(`¡Correo de prueba enviado con PDF adjunto a ${targetEmail.trim()}! Revisa tu bandeja.`, 'success', 6000);
  } catch (err) {
    console.error('Error probando webhook de correo:', err);
    UI.showToast('Error al probar envío: ' + err.message, 'error', 7000);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }
}
