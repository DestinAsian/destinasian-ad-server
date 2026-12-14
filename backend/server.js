const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config();
const { connectDatabase } = require('./config/database');
const { createCorsOptions } = require('./config/cors');

const app = express();

const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) {
  app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
}

// Import scheduled jobs
const { initializeCampaignStatsJob } = require('./jobs/updateCampaignStats');
const { initializeEndDateEnforcementJob } = require('./jobs/enforceEndDates');

// Middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }
}));
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ limit: '25mb', extended: true }));
app.use(cookieParser());

const { csrfProtection } = require('./middleware/csrf');
app.use('/api', csrfProtection);

app.get(['/ad-client.js', '/api/ad-client.js'], (req, res) => {
  res.sendFile(path.resolve(__dirname, '..', 'ad-client.js'));
});

// Routes
const campaignRoutes = require('./routes/campaigns');
const adUnitRoutes = require('./routes/adUnits');
const trackingRoutes = require('./routes/tracking');
const authRoutes = require('./routes/auth');
const accountRoutes = require('./routes/accounts');
const inventoryRoutes = require('./routes/inventories');
const serveRoutes = require('./routes/serve');
const userRoutes = require('./routes/users');
const mediaLibraryRoutes = require('./routes/mediaLibrary');
const reportRoutes = require('./routes/reports');

app.use('/api/auth', authRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/inventories', inventoryRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/ad-units', adUnitRoutes);
app.use('/api/tracking', trackingRoutes);
app.use('/api/serve', serveRoutes);
app.use('/api/users', userRoutes);
app.use('/api/media-library', mediaLibraryRoutes);
app.use('/api/v1/reports', reportRoutes);

// Root endpoint
app.get('/', (req, res) => {
  res.json({ 
    message: 'Ad Server API',
    version: '1.0.0',
    endpoints: {
      health: '/health',
      campaigns: '/api/campaigns',
      adUnits: '/api/ad-units',
      tracking: '/api/tracking',
      dashboard: process.env.DASHBOARD_URL || 'http://localhost:3000'
    }
  });
});

// Health check
app.get('/health', (req, res) => {
  const databaseConnected = mongoose.connection.readyState === 1;
  res.status(databaseConnected ? 200 : 503).json({
    status: databaseConnected ? 'Ad Server is running' : 'Ad Server database is unavailable',
    database: databaseConnected ? 'connected' : 'disconnected'
  });
});

app.use((error, req, res, next) => {
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'Upload payload is too large. GIF files must be 10MB or smaller; PNG, JPG, JPEG, and WebP files must be 1MB or smaller.'
    });
  }

  if (error?.statusCode === 403 && /CORS/i.test(error.message || '')) {
    return res.status(403).json({
      success: false,
      message: 'Origin is not allowed.'
    });
  }

  return next(error);
});

const PORT = process.env.PORT || 5001;
const HOST = process.env.HOST || '0.0.0.0';

const startServer = async () => {
  try {
    const connection = await connectDatabase();
    console.log(`MongoDB connected: ${connection.name}`);

    // Initialize scheduled jobs only after the database is ready.
    initializeCampaignStatsJob();
    initializeEndDateEnforcementJob();

    const server = app.listen(PORT, HOST, () => {
      console.log(`Ad Server backend running on ${HOST}:${PORT}`);
    });

    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use. Stop the existing backend process or set PORT to another value.`);
        process.exit(1);
      }

      throw error;
    });
  } catch (error) {
    console.error('MongoDB connection error:', error.message);
    process.exit(1);
  }
};

startServer();
