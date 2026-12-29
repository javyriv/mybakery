// Utilidades de Interfaz de Usuario y Formateo
const UI = {
  currencySymbol: '₡',
  logoPath: 'icons/logo-dulce-menta.png',
  _logoDataUrl: null,
  _logoPromise: null,

  getLogoSrc() {
    if (this._logoDataUrl) return this._logoDataUrl;
    try {
      return new URL(this.logoPath, window.location.href).href;
    } catch (e) {
      return this.logoPath;
    }
  },

  ensureLogoDataUrl() {
    if (this._logoDataUrl) return Promise.resolve(this._logoDataUrl);
    if (this._logoPromise) return this._logoPromise;

    const absUrl = this.getLogoSrc();
    this._logoPromise = (async () => {
      try {
        const res = await fetch(absUrl, { cache: 'force-cache' });
        if (res.ok) {
          const blob = await res.blob();
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
          if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
            this._logoDataUrl = dataUrl;
            return dataUrl;
          }
        }
      } catch (e) {
        // Fallback a carga por Image + canvas si fetch falla
      }

      try {
        const dataUrl = await new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = img.naturalWidth || 256;
              canvas.height = img.naturalHeight || 256;
              const ctx = canvas.getContext('2d');
              ctx.drawImage(img, 0, 0);
              resolve(canvas.toDataURL('image/png'));
            } catch (_) {
              resolve(absUrl);
            }
          };
          img.onerror = () => resolve(absUrl);
          img.src = absUrl;
        });
        if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
          this._logoDataUrl = dataUrl;
        }
        return dataUrl;
      } catch (_) {
        return absUrl;
      }
    })();

    return this._logoPromise;
  },

  getLogoImgHtml(size = 56, extraStyle = '') {
    const src = this.getLogoSrc();
    return `<img src="${src}" alt="Dulce Menta" style="width:${size}px; height:${size}px; object-fit:contain; border-radius:12px; display:block; flex-shrink:0; ${extraStyle}">`;
  },

  formatCurrency(amount) {
    const num = parseFloat(amount) || 0;
    return `${this.currencySymbol}${num.toLocaleString('es-CR', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  },

  toLocalDateStr(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    if (isNaN(d)) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  },

  getLocalToday(offsetDays = 0) {
    const d = new Date();
    if (offsetDays) d.setDate(d.getDate() + offsetDays);
    return this.toLocalDateStr(d);
  },

  formatDate(dateStr) {
    if (!dateStr) return '';
    const str = String(dateStr).trim();
    // Fecha calendario pura YYYY-MM-DD (sin hora ni zona horaria)
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      const [y, m, d] = str.split('-');
      return `${d}/${m}/${y}`;
    }
    // Fecha con hora local "YYYY-MM-DD HH:MM:SS"
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)) {
      const [y, m, d] = str.slice(0, 10).split('-');
      return `${d}/${m}/${y}`;
    }
    // Timestamp ISO con zona horaria (ej. UTC "...Z") -> convertir a fecha local del navegador
    const d = new Date(str);
    if (!isNaN(d)) {
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yyyy = d.getFullYear();
      return `${dd}/${mm}/${yyyy}`;
    }
    return str;
  },

  showToast(message, type = 'info', duration = 3500) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    let icon = 'ti-info-circle';
    if (type === 'success') icon = 'ti-circle-check';
    if (type === 'error') icon = 'ti-alert-circle';

    toast.innerHTML = `<i class="ti ${icon}" style="font-size: 20px;"></i> <span>${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      toast.style.transition = 'all 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, duration);
  },

  openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.classList.add('open');
      document.body.style.overflow = 'hidden';
    }
  },

  closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
      modal.classList.remove('open');
      document.body.style.overflow = '';
    }
  },

  getStatusBadge(status) {
    switch (status) {
      case 'PENDIENTE':
        return '<span class="badge badge-warning"><i class="ti ti-clock"></i> Pendiente</span>';
      case 'EN_PREPARACION':
        return '<span class="badge badge-mint"><i class="ti ti-flame"></i> En Preparación</span>';
      case 'LISTO':
        return '<span class="badge badge-info"><i class="ti ti-package"></i> Listo p/ Entregar</span>';
      case 'ENTREGADO':
        return '<span class="badge badge-success"><i class="ti ti-check"></i> Entregado</span>';
      case 'CANCELADO':
        return '<span class="badge badge-danger"><i class="ti ti-x"></i> Cancelado</span>';
      default:
        return `<span class="badge badge-neutral">${status}</span>`;
    }
  },

  getPaymentBadge(paymentStatus) {
    switch (paymentStatus) {
      case 'PAGADO':
        return '<span class="badge badge-success">Pagado 100%</span>';
      case 'ABONO_PARCIAL':
        return '<span class="badge badge-warning">Abono Parcial</span>';
      case 'PENDIENTE':
        return '<span class="badge badge-danger">Pendiente</span>';
      default:
        return `<span class="badge badge-neutral">${paymentStatus}</span>`;
    }
  },

  getUserRoleBadge(role) {
    switch (role) {
      case 'ADMIN':
        return '<span class="badge badge-mint"><i class="ti ti-crown"></i> Administrador</span>';
      case 'PASTELERO':
        return '<span class="badge badge-warning"><i class="ti ti-tools-kitchen-2"></i> Pastelero / Panadero</span>';
      case 'VENTAS':
        return '<span class="badge badge-info"><i class="ti ti-tag"></i> Ventas & Caja</span>';
      default:
        return `<span class="badge badge-neutral">${role}</span>`;
    }
  },

  // ==================== SELECTOR INTELIGENTE CON AUTOFILTRO ====================
  _searchableSelects: {},

  normalizeText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  },

  escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  },

  highlightTokens(text, tokens) {
    const safe = this.escapeHtml(text || '');
    if (!tokens || tokens.length === 0) return safe;
    // Resaltar coincidencias sin distinguir mayúsculas ni tildes
    const chars = Array.from(text || '');
    const normChars = chars.map(ch => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
    const normFull = normChars.join('');
    const flags = new Array(chars.length).fill(false);

    for (const tok of tokens) {
      if (!tok) continue;
      let start = 0;
      while (true) {
        const idx = normFull.indexOf(tok, start);
        if (idx === -1) break;
        for (let k = idx; k < idx + tok.length && k < flags.length; k++) {
          flags[k] = true;
        }
        start = idx + tok.length;
      }
    }

    let out = '';
    let inMark = false;
    for (let i = 0; i < chars.length; i++) {
      if (flags[i] && !inMark) {
        out += '<mark class="ss-mark">';
        inMark = true;
      } else if (!flags[i] && inMark) {
        out += '</mark>';
        inMark = false;
      }
      out += this.escapeHtml(chars[i]);
    }
    if (inMark) out += '</mark>';
    return out;
  },

  initSearchableSelect(selectId, opts = {}) {
    const select = document.getElementById(selectId);
    if (!select) return null;
    if (this._searchableSelects[selectId]) {
      this._searchableSelects[selectId].syncDisplayFromSelect();
      return this._searchableSelects[selectId];
    }

    const wasRequired = select.hasAttribute('required');
    if (wasRequired) {
      select.removeAttribute('required');
      select.dataset.ssRequired = 'true';
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'ss-wrapper';
    if (select.style.maxWidth) wrapper.style.maxWidth = select.style.maxWidth;
    if (select.style.minWidth) wrapper.style.minWidth = select.style.minWidth;
    if (select.style.width) wrapper.style.width = select.style.width;
    if (select.style.flex) wrapper.style.flex = select.style.flex;

    select.parentNode.insertBefore(wrapper, select);
    wrapper.appendChild(select);
    select.classList.add('ss-native-select');

    const inputWrap = document.createElement('div');
    inputWrap.className = 'ss-input-wrap';

    const icon = document.createElement('i');
    icon.className = 'ti ti-search ss-search-icon';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-control ss-input';
    input.autocomplete = 'off';
    input.placeholder = opts.placeholder || 'Buscar o seleccionar cliente...';
    if (select.style.minHeight) input.style.minHeight = select.style.minHeight;
    if (select.style.fontSize) input.style.fontSize = select.style.fontSize;

    const actions = document.createElement('div');
    actions.className = 'ss-actions';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ss-clear-btn';
    clearBtn.title = 'Limpiar selección';
    clearBtn.innerHTML = '<i class="ti ti-x"></i>';
    clearBtn.style.display = 'none';

    const chevronBtn = document.createElement('button');
    chevronBtn.type = 'button';
    chevronBtn.className = 'ss-chevron-btn';
    chevronBtn.title = 'Desplegar lista';
    chevronBtn.innerHTML = '<i class="ti ti-chevron-down"></i>';

    actions.appendChild(clearBtn);
    actions.appendChild(chevronBtn);
    inputWrap.appendChild(icon);
    inputWrap.appendChild(input);
    inputWrap.appendChild(actions);

    const dropdown = document.createElement('div');
    dropdown.className = 'ss-dropdown';

    wrapper.appendChild(inputWrap);
    wrapper.appendChild(dropdown);

    let isOpen = false;
    let activeIdx = -1;
    let currentMatches = [];
    let isTyping = false;

    const protoDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');

    const getOptionsData = () => {
      return Array.from(select.options).map(opt => ({
        value: opt.value,
        label: (opt.dataset.label || opt.textContent || '').trim(),
        sub: opt.dataset.sub || '',
        badge: opt.dataset.badge || '',
        badgeType: opt.dataset.badgeType || '',
        searchRaw: `${opt.dataset.label || opt.textContent || ''} ${opt.dataset.search || ''}`
      }));
    };

    const syncDisplayFromSelect = () => {
      if (isTyping) return;
      const val = protoDesc.get.call(select);
      const optsData = getOptionsData();
      const match = optsData.find(o => String(o.value) === String(val));
      if (match && String(val) !== '') {
        input.value = match.label;
        clearBtn.style.display = 'inline-flex';
      } else {
        input.value = '';
        input.placeholder = (match && match.label) ? match.label : (opts.placeholder || 'Buscar o seleccionar cliente...');
        clearBtn.style.display = 'none';
      }
    };

    const filterAndRender = (queryStr = '') => {
      const allOpts = getOptionsData();
      const normQ = UI.normalizeText(queryStr);
      const tokens = normQ ? normQ.split(' ').filter(Boolean) : [];
      const selectedVal = protoDesc.get.call(select);

      let matches = [];
      if (tokens.length === 0) {
        matches = allOpts;
      } else {
        const scored = [];
        for (const o of allOpts) {
          if (String(o.value) === '') continue; // Ocultar opción vacía cuando el usuario está buscando
          const normLabel = UI.normalizeText(o.label);
          const normAll = UI.normalizeText(o.searchRaw);
          if (!tokens.every(t => normAll.includes(t))) continue;

          let score = 10;
          if (normLabel === normQ) score = 100;
          else if (normLabel.startsWith(normQ)) score = 85;
          else if (normLabel.split(' ').some(w => w.startsWith(tokens[0]))) score = 65;
          else if (normLabel.includes(normQ)) score = 50;
          else if (tokens.every(t => normLabel.includes(t))) score = 40;
          else score = 20;

          scored.push({ ...o, _score: score });
        }
        scored.sort((a, b) => b._score - a._score || a.label.localeCompare(b.label));
        matches = scored;
      }

      currentMatches = matches;
      activeIdx = matches.length > 0 ? 0 : -1;

      if (matches.length === 0) {
        dropdown.innerHTML = `<div class="ss-empty"><i class="ti ti-search-off"></i> No se encontraron coincidencias para "${UI.escapeHtml(queryStr)}"</div>`;
        return;
      }

      dropdown.innerHTML = matches.map((m, idx) => {
        const isSel = String(m.value) === String(selectedVal) && String(selectedVal) !== '';
        const isAct = idx === activeIdx;
        return `
          <div class="ss-option ${isSel ? 'selected' : ''} ${isAct ? 'active' : ''}" data-ss-idx="${idx}">
            <div class="ss-option-main">
              <div class="ss-option-title">${UI.highlightTokens(m.label, tokens)}</div>
              ${m.sub ? `<div class="ss-option-sub">${UI.highlightTokens(m.sub, tokens)}</div>` : ''}
            </div>
            ${m.badge ? `<span class="ss-option-badge ${m.badgeType === 'ASOCIACION' ? 'assoc' : ''}">${UI.escapeHtml(m.badge)}</span>` : ''}
          </div>
        `;
      }).join('');

      dropdown.querySelectorAll('.ss-option').forEach(el => {
        el.addEventListener('mousedown', (ev) => {
          ev.preventDefault(); // Evitar blur antes de seleccionar
          const idx = parseInt(el.dataset.ssIdx, 10);
          if (!isNaN(idx) && currentMatches[idx]) {
            chooseOption(currentMatches[idx]);
          }
        });
      });
    };

    const open = (queryOverride = null) => {
      isOpen = true;
      dropdown.classList.add('open');
      filterAndRender(queryOverride !== null ? queryOverride : (isTyping ? input.value : ''));
    };

    const close = () => {
      if (!isOpen) return;
      isOpen = false;
      isTyping = false;
      dropdown.classList.remove('open');
      syncDisplayFromSelect();
    };

    const chooseOption = (optObj) => {
      isTyping = false;
      protoDesc.set.call(select, optObj.value);
      close();
      syncDisplayFromSelect();
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const updateActiveHighlight = () => {
      const items = dropdown.querySelectorAll('.ss-option');
      items.forEach((el, i) => {
        el.classList.toggle('active', i === activeIdx);
        if (i === activeIdx) el.scrollIntoView({ block: 'nearest' });
      });
    };

    input.addEventListener('focus', () => {
      isTyping = false;
      input.select();
      open('');
    });

    input.addEventListener('input', () => {
      isTyping = true;
      clearBtn.style.display = input.value ? 'inline-flex' : 'none';
      if (!isOpen) {
        isOpen = true;
        dropdown.classList.add('open');
      }
      filterAndRender(input.value);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!isOpen) { open(); return; }
        if (currentMatches.length > 0) {
          activeIdx = (activeIdx + 1) % currentMatches.length;
          updateActiveHighlight();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) { open(); return; }
        if (currentMatches.length > 0) {
          activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
          updateActiveHighlight();
        }
      } else if (e.key === 'Enter') {
        if (isOpen && activeIdx >= 0 && currentMatches[activeIdx]) {
          e.preventDefault();
          chooseOption(currentMatches[activeIdx]);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
        input.blur();
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (!wrapper.contains(document.activeElement)) {
          if (isTyping && input.value.trim() === '') {
            // El usuario borró todo -> limpiar selección
            isTyping = false;
            const prevVal = protoDesc.get.call(select);
            if (prevVal !== '') {
              protoDesc.set.call(select, '');
              select.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
          close();
        }
      }, 140);
    });

    clearBtn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      isTyping = false;
      protoDesc.set.call(select, '');
      input.value = '';
      clearBtn.style.display = 'none';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      input.focus();
      open('');
    });

    chevronBtn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      if (isOpen) {
        close();
      } else {
        input.focus();
        open('');
      }
    });

    // Interceptar select.value = ... para sincronizar automáticamente la UI
    Object.defineProperty(select, 'value', {
      get() { return protoDesc.get.call(this); },
      set(val) {
        protoDesc.set.call(this, val);
        syncDisplayFromSelect();
      },
      configurable: true
    });

    // Observar cambios en <option> (cuando se repuebla la lista de clientes)
    const observer = new MutationObserver(() => {
      syncDisplayFromSelect();
      if (isOpen) filterAndRender(isTyping ? input.value : '');
    });
    observer.observe(select, { childList: true });

    const controller = {
      syncDisplayFromSelect,
      open,
      close,
      focus: () => { input.focus(); open(''); },
      input
    };
    this._searchableSelects[selectId] = controller;
    syncDisplayFromSelect();
    return controller;
  },

  syncSearchableSelect(selectId) {
    const ctrl = this._searchableSelects[selectId];
    if (ctrl) ctrl.syncDisplayFromSelect();
  },

  focusSearchableSelect(selectId) {
    const ctrl = this._searchableSelects[selectId];
    if (ctrl) ctrl.focus();
  }
};

// Exportar globalmente para eventos onclick en HTML
window.openModal = function(modalId) { UI.openModal(modalId); };
window.closeModal = function(modalId) { UI.closeModal(modalId); };

// Precargar el logo oficial en Base64 para PDFs, tickets e impresión inmediata
if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => UI.ensureLogoDataUrl());
  } else {
    UI.ensureLogoDataUrl();
  }
}

// NOTA: Se deshabilita el cierre al hacer click fuera del sheet para evitar
// pérdida accidental de datos al seleccionar texto o hacer click fuera.
// Las ventanas ahora solo se cierran explícitamente mediante Aceptar, Cancelar o Cerrar (×).
