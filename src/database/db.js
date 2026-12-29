const path = require('path');
const fs = require('fs');
require('dotenv').config();

const dbPath = process.env.DB_PATH || path.join(__dirname, '../../data/bakery.db');
const resolvedDbPath = path.resolve(process.cwd(), dbPath);

// Asegurar que la carpeta 'data' exista
const dbDir = path.dirname(resolvedDbPath);
if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
}

let dbInstance = null;

function getDb() {
    if (dbInstance) return dbInstance;

    try {
        // Intentar usar el módulo nativo de Node.js 22+ (sin dependencias externas C++)
        const { DatabaseSync } = require('node:sqlite');
        const db = new DatabaseSync(resolvedDbPath);
        
        // Habilitar Foreign Keys y modo WAL para alta concurrencia
        db.exec('PRAGMA foreign_keys = ON;');
        db.exec('PRAGMA journal_mode = WAL;');

        dbInstance = {
            native: db,
            type: 'node:sqlite',
            query(sql, params = []) {
                const stmt = db.prepare(sql);
                return stmt.all(...params);
            },
            get(sql, params = []) {
                const stmt = db.prepare(sql);
                return stmt.get(...params) || null;
            },
            run(sql, params = []) {
                const stmt = db.prepare(sql);
                return stmt.run(...params);
            },
            exec(sql) {
                return db.exec(sql);
            },
            transaction(callback) {
                db.exec('BEGIN TRANSACTION;');
                try {
                    const result = callback(this);
                    db.exec('COMMIT;');
                    return result;
                } catch (err) {
                    db.exec('ROLLBACK;');
                    throw err;
                }
            }
        };

        // Aplicar migraciones incrementales seguras si las tablas ya existen
        applyIncrementalMigrations(dbInstance);
    } catch (err) {
        console.error('Error inicializando SQLite:', err);
        throw err;
    }

    return dbInstance;
}

function applyIncrementalMigrations(db) {
    try {
        const tables = db.query("SELECT name FROM sqlite_master WHERE type='table'").map(t => t.name);
        if (!tables.includes('associations')) {
            db.exec(`
                CREATE TABLE IF NOT EXISTS associations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    contact_name TEXT DEFAULT '',
                    phone TEXT DEFAULT '',
                    email TEXT DEFAULT '',
                    commission_pct REAL NOT NULL DEFAULT 10,
                    notes TEXT DEFAULT '',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `);
        }
        if (tables.includes('customers')) {
            const cols = db.query('PRAGMA table_info(customers)').map(c => c.name);
            if (!cols.includes('client_type')) {
                db.exec("ALTER TABLE customers ADD COLUMN client_type TEXT NOT NULL DEFAULT 'VENTA_DIRECTA';");
            }
            if (!cols.includes('association_id')) {
                db.exec("ALTER TABLE customers ADD COLUMN association_id INTEGER;");
            }
            if (!cols.includes('association_name')) {
                db.exec("ALTER TABLE customers ADD COLUMN association_name TEXT DEFAULT '';");
            }
            if (!cols.includes('association_commission_pct')) {
                db.exec("ALTER TABLE customers ADD COLUMN association_commission_pct REAL;");
            }
        }
        if (tables.includes('orders')) {
            const orderCols = db.query('PRAGMA table_info(orders)').map(c => c.name);
            if (!orderCols.includes('sale_type')) {
                db.exec("ALTER TABLE orders ADD COLUMN sale_type TEXT;");
            }
            if (!orderCols.includes('association_id')) {
                db.exec("ALTER TABLE orders ADD COLUMN association_id INTEGER;");
            }
            if (!orderCols.includes('association_name')) {
                db.exec("ALTER TABLE orders ADD COLUMN association_name TEXT DEFAULT '';");
            }
            if (!orderCols.includes('association_commission_pct')) {
                db.exec("ALTER TABLE orders ADD COLUMN association_commission_pct REAL;");
            }
        }
        if (!tables.includes('invoices')) {
            db.exec(`
                CREATE TABLE IF NOT EXISTS invoices (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    invoice_number TEXT UNIQUE NOT NULL,
                    consecutive_num INTEGER NOT NULL,
                    recipient_type TEXT NOT NULL DEFAULT 'CLIENTE',
                    customer_id INTEGER,
                    association_id INTEGER,
                    recipient_name TEXT NOT NULL,
                    recipient_tax_id TEXT DEFAULT '',
                    recipient_phone TEXT DEFAULT '',
                    recipient_email TEXT DEFAULT '',
                    recipient_address TEXT DEFAULT '',
                    issue_date TEXT NOT NULL,
                    due_date TEXT DEFAULT '',
                    sale_condition TEXT NOT NULL DEFAULT 'CONTADO',
                    payment_method TEXT NOT NULL DEFAULT 'SINPE_TRANSFERENCIA',
                    payment_status TEXT NOT NULL DEFAULT 'PENDIENTE',
                    subtotal REAL NOT NULL DEFAULT 0,
                    discount_amount REAL NOT NULL DEFAULT 0,
                    commission_pct REAL NOT NULL DEFAULT 0,
                    commission_amount REAL NOT NULL DEFAULT 0,
                    deduct_commission INTEGER NOT NULL DEFAULT 0,
                    tax_pct REAL NOT NULL DEFAULT 0,
                    tax_amount REAL NOT NULL DEFAULT 0,
                    total_amount REAL NOT NULL DEFAULT 0,
                    total_paid REAL NOT NULL DEFAULT 0,
                    balance_due REAL NOT NULL DEFAULT 0,
                    order_ids_json TEXT NOT NULL DEFAULT '[]',
                    items_json TEXT NOT NULL DEFAULT '[]',
                    notes TEXT DEFAULT '',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
            `);
        }
        if (tables.includes('settings')) {
            const assocSetting = db.get("SELECT value FROM settings WHERE key = 'association_commission_pct'");
            if (!assocSetting) {
                db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('association_commission_pct', '10')");
            }
            const invPrefix = db.get("SELECT value FROM settings WHERE key = 'invoice_prefix'");
            if (!invPrefix) {
                db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('invoice_prefix', 'FAC')");
            }
            const invNext = db.get("SELECT value FROM settings WHERE key = 'invoice_next_consecutive'");
            if (!invNext) {
                db.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('invoice_next_consecutive', '1')");
            }
        }
    } catch (migErr) {
        console.warn('Advertencia en migración de clientes/asociaciones:', migErr.message);
    }
}

// Inicializar tablas según schema.sql y aplicar migraciones seguras
function initSchema() {
    const db = getDb();
    const schemaFile = path.join(__dirname, 'schema.sql');
    if (fs.existsSync(schemaFile)) {
        const sql = fs.readFileSync(schemaFile, 'utf8');
        db.exec(sql);
    }
    applyIncrementalMigrations(db);
}

module.exports = {
    getDb,
    initSchema,
    query: (sql, params) => getDb().query(sql, params),
    get: (sql, params) => getDb().get(sql, params),
    run: (sql, params) => getDb().run(sql, params),
    exec: (sql) => getDb().exec(sql),
    transaction: (cb) => getDb().transaction(cb)
};
