require('dotenv').config();
const { loadConfig } = require('./config');

const config = loadConfig();

const { createClerkClient } = require('@clerk/backend');
const { prisma } = require('./db');
const { createStore } = require('./store');
const { createApp } = require('./app');
const { createApiRouter } = require('./routes/api');
const { createGithub } = require('./github');
const { createWebhookHandler } = require('./webhook');
const { createReviewer } = require('./reviewer');
const { createMailer } = require('./mailer');
const { createSessionVerifier } = require('./auth/session');
const { createIdentityResolver } = require('./auth/identity');
const { createRepoAccess } = require('./auth/repoAccess');

const store = createStore(prisma);
const github = createGithub(config);
const clerk = createClerkClient({ secretKey: config.clerkSecretKey });

const app = createApp({
  store,
  webhookHandler: createWebhookHandler({
    config,
    store,
    github,
    reviewer: createReviewer(config),
    mailer: createMailer(config),
  }),
  apiRouter: createApiRouter({
    store,
    resolveIdentity: createIdentityResolver({ clerk, store }),
    repoAccess: createRepoAccess({ store, github, ttlMs: config.repoAccessTtlMs }),
  }),
  verifySession: createSessionVerifier({
    secretKey: config.clerkSecretKey,
    authorizedParties: config.clerkAuthorizedParties,
  }),
});

app.listen(config.port, () => {
  console.log(`Backend server listening on port ${config.port}`);
});
