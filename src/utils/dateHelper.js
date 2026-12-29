// Utilidades de fecha y hora en zona horaria LOCAL (evita saltos de día por UTC después de las 6:00 PM en Costa Rica UTC-6)

function formatLocalDate(d = new Date()) {
    const dt = d instanceof Date ? d : new Date(d);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function getLocalToday() {
    return formatLocalDate(new Date());
}

function getLocalDayOffset(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return formatLocalDate(d);
}

function getLocalMonthRange(monthOffset = 0) {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
    const y = target.getFullYear();
    const m = target.getMonth() + 1;
    const lastDay = new Date(y, m, 0).getDate();
    return {
        start: `${y}-${String(m).padStart(2, '0')}-01`,
        end: `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
    };
}

module.exports = {
    formatLocalDate,
    getLocalToday,
    getLocalDayOffset,
    getLocalMonthRange
};
