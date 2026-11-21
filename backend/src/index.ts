import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { createClerkClient } from '@clerk/backend';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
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
const logger = createLogger({ level: config.logLevel });

const prisma = new PrismaClient();
const store = createStore(prisma);
const github = createGithub(config, { logger });
const clerk = createClerkClient({ secretKey: config.clerkSecretKey });

const app = createApp({
  logger,
  store,
  webhookHandler: createWebhookHandler({
    config,
    store,
    github,
    reviewer: createReviewer(config, { logger }),
    mailer: createMailer(config, { logger }),
    logger,
  }),
  apiRouter: createApiRouter({
    store,
    resolveIdentity: createIdentityResolver({ clerk, store }),
    repoAccess: createRepoAccess({ store, github, ttlMs: config.repoAccessTtlMs, logger }),
  }),
  verifySession: createSessionVerifier({
    secretKey: config.clerkSecretKey,
    authorizedParties: config.clerkAuthorizedParties,
  }),
});

app.listen(config.port, () => {
  logger.info({ port: config.port }, 'backend listening');
});
