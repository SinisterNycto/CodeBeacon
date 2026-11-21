import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { createClerkClient } from '@clerk/backend';
import { loadConfig } from './config.js';
import { createStore } from './store.js';
import { createApp } from './app.js';
import { createApiRouter } from './routes/api.js';
import { createGithub } from './github.js';
import { createWebhookHandler } from './webhook.js';
import { createReviewer } from './reviewer.js';
import { createMailer } from './mailer.js';
import { createSessionVerifier } from './auth/session.js';
import { createIdentityResolver } from './auth/identity.js';
import { createRepoAccess } from './auth/repoAccess.js';

const config = loadConfig();

const prisma = new PrismaClient();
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
