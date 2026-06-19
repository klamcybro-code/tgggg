const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const multer = require('multer');

// ============================================================
//  НАСТРОЙКИ
// ============================================================

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Создаём папку для загрузок
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}
app.use('/uploads', express.static(uploadDir));

// ============================================================
//  НАСТРОЙКА MULTER (загрузка фото)
// ============================================================

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const unique = Date.now() + '_' + Math.random().toString(36).slice(2, 6);
        const ext = path.extname(file.originalname);
        cb(null, unique + ext);
    }
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
    fileFilter: function (req, file, cb) {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Неподдерживаемый формат файла'));
        }
    }
});

// ============================================================
//  БАЗА ДАННЫХ (SQLite)
// ============================================================

const db = new sqlite3.Database('./messenger.db', (err) => {
    if (err) {
        console.error('❌ Ошибка БД:', err);
    } else {
        console.log('✅ База данных подключена');
        createTables();
        seedTestUser();
    }
});

function createTables() {
    db.run(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password TEXT NOT NULL,
            displayName TEXT,
            bio TEXT,
            avatar TEXT,
            online INTEGER DEFAULT 0,
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS chats (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT DEFAULT 'private',
            name TEXT,
            creatorId INTEGER,
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS chat_participants (
            chatId INTEGER,
            userId INTEGER,
            PRIMARY KEY (chatId, userId)
        )
    `);

    db.run(`
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chatId INTEGER,
            senderId INTEGER,
            text TEXT,
            filePath TEXT,
            fileType TEXT,
            type TEXT DEFAULT 'message',
            time TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);
}

function seedTestUser() {
    db.get('SELECT * FROM users WHERE username = "admin"', (err, row) => {
        if (!row) {
            db.run(`
                INSERT INTO users (username, password, displayName, bio, avatar)
                VALUES ('admin', 'admin123', 'Администратор', 'Добро пожаловать!', '🚀')
            `);
            console.log('✅ Тестовый пользователь: admin / admin123');
        }
    });
}

// ============================================================
//  API: ПОЛЬЗОВАТЕЛИ
// ============================================================

app.post('/api/register', (req, res) => {
    const { username, password, displayName } = req.body;
    if (!username || !password) {
        return res.status(400).json({ error: 'Логин и пароль обязательны' });
    }

    db.run(`
        INSERT INTO users (username, password, displayName, bio, avatar)
        VALUES (?, ?, ?, ?, ?)
    `, [username, password, displayName || username, 'Привет!', '👤'], function(err) {
        if (err) {
            return res.status(400).json({ error: err.message });
        }
        res.json({ success: true, userId: this.lastID });
    });
});

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    db.get(`
        SELECT * FROM users WHERE username = ? AND password = ?
    `, [username, password], (err, row) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        if (!row) {
            return res.status(401).json({ error: 'Неверный логин или пароль' });
        }
        db.run('UPDATE users SET online = 1 WHERE id = ?', [row.id]);
        res.json({ success: true, user: row });
    });
});

app.get('/api/users/:userId', (req, res) => {
    const userId = req.params.userId;
    db.get(`
        SELECT id, username, displayName, bio, avatar, online
        FROM users WHERE id = ?
    `, [userId], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(row);
    });
});

app.get('/api/users', (req, res) => {
    const excludeId = req.query.exclude || 0;
    db.all(`
        SELECT id, username, displayName, bio, avatar, online
        FROM users WHERE id != ?
    `, [excludeId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/profile/:userId', (req, res) => {
    const { displayName, bio, avatar } = req.body;
    const userId = req.params.userId;
    db.run(`
        UPDATE users SET displayName = ?, bio = ?, avatar = ?
        WHERE id = ?
    `, [displayName, bio, avatar, userId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

// ============================================================
//  API: ЗАГРУЗКА ФОТО
// ============================================================

app.post('/api/upload', upload.single('file'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'Файл не загружен' });
    }
    
    const fileUrl = '/uploads/' + req.file.filename;
    res.json({
        success: true,
        filePath: fileUrl,
        fileType: req.file.mimetype,
        originalName: req.file.originalname
    });
});

// ============================================================
//  API: ЧАТЫ
// ============================================================

app.post('/api/chat/private', (req, res) => {
    const { user1, user2 } = req.body;
    
    db.get(`
        SELECT c.id FROM chats c
        JOIN chat_participants p1 ON p1.chatId = c.id AND p1.userId = ?
        JOIN chat_participants p2 ON p2.chatId = c.id AND p2.userId = ?
        WHERE c.type = 'private'
    `, [user1, user2], (err, row) => {
        if (row) {
            return res.json({ chatId: row.id });
        }
        
        db.run('INSERT INTO chats (type) VALUES ("private")', function(err) {
            if (err) return res.status(500).json({ error: err.message });
            const chatId = this.lastID;
            
            db.run('INSERT INTO chat_participants (chatId, userId) VALUES (?, ?), (?, ?)',
                [chatId, user1, chatId, user2], (err) => {
                    if (err) return res.status(500).json({ error: err.message });
                    res.json({ chatId: chatId });
                });
        });
    });
});

app.post('/api/chat/group', (req, res) => {
    const { name, creatorId, members } = req.body;
    if (!name || !creatorId) {
        return res.status(400).json({ error: 'Название и создатель обязательны' });
    }

    db.run('INSERT INTO chats (type, name, creatorId) VALUES ("group", ?, ?)',
        [name, creatorId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            const chatId = this.lastID;
            
            db.run('INSERT INTO chat_participants (chatId, userId) VALUES (?, ?)',
                [chatId, creatorId]);
            
            if (members && members.length > 0) {
                members.forEach(userId => {
                    db.run('INSERT OR IGNORE INTO chat_participants (chatId, userId) VALUES (?, ?)',
                        [chatId, userId]);
                });
            }
            
            res.json({ chatId: chatId });
        });
});

app.get('/api/chats/:userId', (req, res) => {
    const userId = req.params.userId;
    db.all(`
        SELECT 
            c.id, c.type, c.name, c.creatorId,
            GROUP_CONCAT(p.userId) as participants
        FROM chats c
        JOIN chat_participants p ON p.chatId = c.id
        WHERE c.id IN (
            SELECT chatId FROM chat_participants WHERE userId = ?
        )
        GROUP BY c.id
        ORDER BY (
            SELECT MAX(timestamp) FROM messages WHERE chatId = c.id
        ) DESC
    `, [userId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        
        const result = rows.map(row => {
            const participantIds = row.participants ? row.participants.split(',').map(Number) : [];
            return { ...row, participants: participantIds };
        });
        
        res.json(result);
    });
});

app.get('/api/messages/:chatId', (req, res) => {
    const chatId = req.params.chatId;
    db.all(`
        SELECT m.*, u.displayName as senderName, u.avatar as senderAvatar
        FROM messages m
        JOIN users u ON u.id = m.senderId
        WHERE m.chatId = ?
        ORDER BY m.timestamp ASC
    `, [chatId], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// ============================================================
//  SOCKET.IO (реальное время)
// ============================================================

const onlineUsers = {};

io.on('connection', (socket) => {
    console.log('🔗 Новое подключение:', socket.id);

    socket.on('user-online', (userId) => {
        onlineUsers[userId] = socket.id;
        db.run('UPDATE users SET online = 1 WHERE id = ?', [userId]);
        io.emit('user-status', { userId, online: true });
    });

    socket.on('send-message', (data) => {
        const { chatId, senderId, text, filePath, fileType } = data;
        
        const time = new Date().toLocaleString('ru-RU', { hour: '2-digit', minute: '2-digit' });
        db.run(`
            INSERT INTO messages (chatId, senderId, text, filePath, fileType, time)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [chatId, senderId, text || '', filePath || null, fileType || null, time], function(err) {
            if (err) {
                console.error('Ошибка сохранения:', err);
                return;
            }
            
            const msgId = this.lastID;
            
            db.all('SELECT userId FROM chat_participants WHERE chatId = ?', [chatId], (err, participants) => {
                if (err) return;
                
                participants.forEach(p => {
                    const socketId = onlineUsers[p.userId];
                    if (socketId) {
                        io.to(socketId).emit('new-message', {
                            id: msgId,
                            chatId: chatId,
                            senderId: senderId,
                            text: text || '',
                            filePath: filePath || null,
                            fileType: fileType || null,
                            time: time,
                            senderName: data.senderName
                        });
                    }
                });
            });
        });
    });

    socket.on('user-offline', (userId) => {
        delete onlineUsers[userId];
        db.run('UPDATE users SET online = 0 WHERE id = ?', [userId]);
        io.emit('user-status', { userId, online: false });
    });

    socket.on('disconnect', () => {
        console.log('🔴 Отключение:', socket.id);
        for (const [userId, socketId] of Object.entries(onlineUsers)) {
            if (socketId === socket.id) {
                delete onlineUsers[userId];
                db.run('UPDATE users SET online = 0 WHERE id = ?', [userId]);
                io.emit('user-status', { userId, online: false });
            }
        }
    });
});

// ============================================================
//  ЗАПУСК
// ============================================================

server.listen(PORT, '0.0.0.0', () => {
    console.log(`
    ============================================
    ✅ МЕССЕНДЖЕР С ФОТО ЗАПУЩЕН!
    ============================================
    🌐 Порт: ${PORT}
    📌 Тестовый вход: admin / admin123
    📸 Поддержка фото и файлов: ДА
    ============================================
    `);
});