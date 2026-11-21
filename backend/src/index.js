require('dotenv').config();
const { loadConfig } = require('./config');

const config = loadConfig();

const { prisma } = require('./db');
const { createStore } = require('./store');
const { createApp } = require('./app');
const { createLegacyRouter } = require('./routes/legacy');
const { handleWebhook } = require('./webhook');
const { createSessionVerifier } = require('./auth/session');

const app = createApp({
  store: createStore(prisma),
  webhookHandler: handleWebhook,
  apiRouter: createLegacyRouter(prisma),
  verifySession: createSessionVerifier({
    secretKey: config.clerkSecretKey,
    authorizedParties: config.clerkAuthorizedParties,
  }),
});

app.listen(config.port, () => {
  console.log(`Backend server listening on port ${config.port}`);
});
