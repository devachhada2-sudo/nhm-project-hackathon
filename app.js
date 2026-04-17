const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname)); // Serve all static files including home.html
app.use('/uploads', express.static('uploads'));

// Create uploads directory
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    console.log('✅ Created uploads directory');
}

// File upload configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads');
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, 'evidence-' + uniqueSuffix + path.extname(file.originalname));
    }
});

const upload = multer({ 
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 }
});

// Database configuration
const dbConfig = {
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || 'jatin5169@',
    database: process.env.DB_NAME || 'nhm_fund_monitor'
};

// Database connection
let db;
async function initDB() {
    try {
        console.log('🔄 Connecting to database with password jatin5169@...');
        
        db = await mysql.createConnection(dbConfig);
        console.log('✅ Connected to MySQL database successfully!');
        
    } catch (error) {
        console.error('❌ Database connection failed:', error.message);
        console.log('💡 Please run these commands in MySQL:');
        console.log('   CREATE DATABASE nhm_fund_monitor;');
        console.log('   USE nhm_fund_monitor;');
        console.log('   Then run the SQL commands from schema.sql');
        process.exit(1);
    }
}

// Authentication middleware
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Access token required' });
    }

    jwt.verify(token, process.env.JWT_SECRET || 'nhm_secret_2024', (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'Invalid token' });
        }
        req.user = user;
        next();
    });
};

// Role-based middleware
const requireRole = (roles) => (req, res, next) => {
    if (!roles.includes(req.user.role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
};

// Routes

// Serve home.html as main page
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'home.html'));
});

// Health check
app.get('/api/health', async (req, res) => {
    try {
        const [result] = await db.execute('SELECT 1 as test');
        res.json({ 
            status: 'OK', 
            database: 'Connected',
            timestamp: new Date().toISOString(),
            message: 'NHM Fund Monitor API is running!'
        });
    } catch (error) {
        res.status(500).json({ error: 'Database connection failed' });
    }
});

// Login
app.post('/api/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        
        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password required' });
        }

        console.log('Login attempt for:', email);
        
        const [users] = await db.execute(
            'SELECT id, name, email, password, role FROM users WHERE email = ?',
            [email]
        );

        if (users.length === 0) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const user = users[0];
        
        // Simple password check for demo
        if (password !== user.password) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const token = jwt.sign(
            { id: user.id, email: user.email, role: user.role },
            process.env.JWT_SECRET || 'nhm_secret_2024',
            { expiresIn: '24h' }
        );

        res.json({ 
            token, 
            user: { 
                id: user.id, 
                name: user.name, 
                email: user.email, 
                role: user.role 
            } 
        });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Dashboard data
app.get('/api/dashboard', authenticateToken, async (req, res) => {
    try {
        const [[projectCount]] = await db.execute('SELECT COUNT(*) as count FROM projects WHERE status != "completed"');
        const [[financials]] = await db.execute(`
            SELECT 
                SUM(alloc_amount) as totalAllocation,
                SUM(total_spent) as totalSpent 
            FROM projects
            WHERE status != "completed"
        `);

        const [districts] = await db.execute(`
            SELECT 
                d.id,
                d.name,
                COUNT(p.id) as projectCount,
                COALESCE(SUM(p.alloc_amount), 0) as totalAllocation,
                COALESCE(SUM(p.total_spent), 0) as totalSpent,
                CASE 
                    WHEN SUM(p.alloc_amount) = 0 THEN 0
                    ELSE ROUND((SUM(p.total_spent) / SUM(p.alloc_amount)) * 100, 2)
                END as utilizationPercent,
                CASE 
                    WHEN (SUM(p.total_spent) / SUM(p.alloc_amount)) * 100 > 75 THEN 'high'
                    WHEN (SUM(p.total_spent) / SUM(p.alloc_amount)) * 100 > 50 THEN 'medium'
                    ELSE 'low'
                END as utilizationLevel
            FROM districts d
            LEFT JOIN projects p ON d.id = p.district_id AND p.status != "completed"
            GROUP BY d.id, d.name
        `);

        const [projects] = await db.execute(`
            SELECT 
                p.*,
                d.name as district_name,
                s.name as scheme_name,
                ROUND((p.total_spent / p.alloc_amount) * 100, 2) as utilizationPercent,
                CASE 
                    WHEN (p.total_spent / p.alloc_amount) * 100 > 75 THEN 'high'
                    WHEN (p.total_spent / p.alloc_amount) * 100 > 50 THEN 'medium'
                    ELSE 'low'
                END as utilizationLevel,
                COALESCE((SELECT latitude FROM evidence_media em WHERE em.project_id = p.id ORDER BY em.created_at DESC LIMIT 1), 
                         d.id * 0.1 + 18.5) as latitude,
                COALESCE((SELECT longitude FROM evidence_media em WHERE em.project_id = p.id ORDER BY em.created_at DESC LIMIT 1), 
                         d.id * 0.1 + 73.8) as longitude
            FROM projects p
            LEFT JOIN districts d ON p.district_id = d.id
            LEFT JOIN schemes s ON p.scheme_id = s.id
            WHERE p.status != "completed"
        `);

        const [[anomalies]] = await db.execute('SELECT COUNT(*) as count FROM anomalies WHERE is_resolved = FALSE');

        res.json({
            totalProjects: projectCount.count,
            totalAllocation: financials.totalAllocation || 0,
            totalSpent: financials.totalSpent || 0,
            districts,
            projects,
            anomalyCount: anomalies.count
        });
    } catch (error) {
        console.error('Dashboard error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Projects
app.get('/api/projects', authenticateToken, async (req, res) => {
    try {
        const [projects] = await db.execute(`
            SELECT 
                p.*,
                d.name as district_name,
                s.name as scheme_name,
                ROUND((p.total_spent / p.alloc_amount) * 100, 2) as utilizationPercent,
                CASE 
                    WHEN (p.total_spent / p.alloc_amount) * 100 > 75 THEN 'high'
                    WHEN (p.total_spent / p.alloc_amount) * 100 > 50 THEN 'medium'
                    ELSE 'low'
                END as utilizationLevel,
                COALESCE(
                    (SELECT AVG(completion_percent) FROM milestones m WHERE m.project_id = p.id),
                    0
                ) as physical_progress_percent
            FROM projects p
            LEFT JOIN districts d ON p.district_id = d.id
            LEFT JOIN schemes s ON p.scheme_id = s.id
            ORDER BY p.created_at DESC
        `);

        res.json(projects);
    } catch (error) {
        console.error('Projects error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Project details
app.get('/api/projects/:id', authenticateToken, async (req, res) => {
    try {
        const projectId = req.params.id;

        const [projects] = await db.execute(`
            SELECT p.*, d.name as district_name, s.name as scheme_name
            FROM projects p
            LEFT JOIN districts d ON p.district_id = d.id
            LEFT JOIN schemes s ON p.scheme_id = s.id
            WHERE p.id = ?
        `, [projectId]);

        if (projects.length === 0) {
            return res.status(404).json({ error: 'Project not found' });
        }

        const project = projects[0];
        const [milestones] = await db.execute('SELECT * FROM milestones WHERE project_id = ? ORDER BY due_date', [projectId]);
        const [expenditures] = await db.execute('SELECT * FROM expenditures WHERE project_id = ? ORDER BY expenditure_date DESC', [projectId]);
        const [evidenceMedia] = await db.execute('SELECT * FROM evidence_media WHERE project_id = ? ORDER BY created_at DESC', [projectId]);

        res.json({
            ...project,
            milestones,
            expenditures,
            evidence_media: evidenceMedia
        });
    } catch (error) {
        console.error('Project detail error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Evidence upload
app.post('/api/projects/:id/evidence', authenticateToken, upload.single('image'), async (req, res) => {
    try {
        const projectId = req.params.id;
        const { milestone_id, latitude, longitude, comments } = req.body;

        if (!req.file) {
            return res.status(400).json({ error: 'Image file is required' });
        }

        const [result] = await db.execute(
            `INSERT INTO evidence_media (project_id, milestone_id, file_path, latitude, longitude, comments, created_by) 
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [projectId, milestone_id, req.file.filename, latitude, longitude, comments, req.user.id]
        );

        res.json({ 
            id: result.insertId, 
            message: 'Evidence uploaded successfully',
            file_path: req.file.filename 
        });
    } catch (error) {
        console.error('Evidence upload error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Expenditures
app.post('/api/projects/:id/expenditures', authenticateToken, requireRole(['admin', 'finance_officer']), async (req, res) => {
    try {
        const projectId = req.params.id;
        const { amount, description, expenditure_date, milestone_id, voucher_number } = req.body;

        const [result] = await db.execute(
            `INSERT INTO expenditures (project_id, amount, description, expenditure_date, milestone_id, voucher_number, created_by) 
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [projectId, amount, description, expenditure_date, milestone_id, voucher_number, req.user.id]
        );

        // Update project total spent
        await db.execute(
            'UPDATE projects SET total_spent = total_spent + ? WHERE id = ?',
            [amount, projectId]
        );

        res.json({ id: result.insertId, message: 'Expenditure recorded successfully' });
    } catch (error) {
        console.error('Create expenditure error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Anomalies
app.get('/api/anomalies', authenticateToken, async (req, res) => {
    try {
        const [anomalies] = await db.execute(`
            SELECT a.*, p.name as project_name 
            FROM anomalies a 
            LEFT JOIN projects p ON a.project_id = p.id 
            WHERE a.is_resolved = FALSE
            ORDER BY 
                CASE a.severity 
                    WHEN 'high' THEN 1
                    WHEN 'medium' THEN 2
                    WHEN 'low' THEN 3
                END,
                a.created_at DESC
        `);
        res.json(anomalies);
    } catch (error) {
        console.error('Anomalies error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Users (Admin only)
app.get('/api/users', authenticateToken, requireRole(['admin']), async (req, res) => {
    try {
        const [users] = await db.execute(`
            SELECT id, name, email, role, is_active, created_at 
            FROM users 
            ORDER BY created_at DESC
        `);
        res.json(users);
    } catch (error) {
        console.error('Users error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.post('/api/users', authenticateToken, requireRole(['admin']), async (req, res) => {
    try {
        const { name, email, password, role } = req.body;
        
        const [result] = await db.execute(
            'INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)',
            [name, email, password, role]
        );

        res.json({ id: result.insertId, message: 'User created successfully' });
    } catch (error) {
        console.error('Create user error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Offline sync
app.post('/api/sync-local', authenticateToken, async (req, res) => {
    try {
        const { items } = req.body;
        let syncedCount = 0;

        for (const item of items) {
            await db.execute(
                `INSERT INTO evidence_media (project_id, milestone_id, file_path, latitude, longitude, comments, created_by, created_at) 
                 VALUES (?, ?, 'synced-offline.jpg', ?, ?, ?, ?, ?)`,
                [item.projectId, item.milestoneId, item.latitude, item.longitude, item.comments, req.user.id, item.timestamp]
            );
            syncedCount++;
        }

        res.json({ 
            synced: syncedCount, 
            message: 'Offline data synced successfully' 
        });
    } catch (error) {
        console.error('Sync error:', error);
        res.status(500).json({ error: 'Sync failed' });
    }
});

// Serve placeholder image
app.get('/uploads/placeholder.jpg', (req, res) => {
    const svg = `
        <svg width="400" height="300" xmlns="http://www.w3.org/2000/svg">
            <rect width="100%" height="100%" fill="#4F46E5"/>
            <text x="50%" y="45%" text-anchor="middle" font-family="Arial" font-size="24" fill="white">NHM Evidence</text>
            <text x="50%" y="55%" text-anchor="middle" font-family="Arial" font-size="16" fill="white">Project Photo</text>
        </svg>
    `;
    res.set('Content-Type', 'image/svg+xml');
    res.send(svg);
});

// Handle all other routes - serve home.html (SPA support)
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'home.html'));
});

// Start server
async function startServer() {
    try {
        await initDB();
        app.listen(PORT, () => {
            console.log('🚀 NHM Fund Monitor Server Started!');
            console.log(`📍 Port: ${PORT}`);
            console.log(`🌐 Website: http://localhost:${PORT}`);
            console.log(`📊 API: http://localhost:${PORT}/api`);
            console.log(`🗄️ Database: Connected with password jatin5169@`);
            console.log('\n👤 Demo Login Credentials:');
            console.log('   Admin: admin@nhm.com / admin123');
            console.log('   Field Auditor: auditor@nhm.com / auditor123');
            console.log('\n✅ Open: http://localhost:3000');
        });
    } catch (error) {
        console.error('Failed to start server:', error);
        process.exit(1);
    }
}

startServer();