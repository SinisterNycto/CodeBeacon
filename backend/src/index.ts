import 'dotenv/config';
import type { Server } from 'node:http';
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
import { createVerifier } from './review/verify.js';
import { createModelProvider } from './model/index.js';
import { createMailer } from './mailer.js';
import { createSessionVerifier } from './auth/session.js';
import { createIdentityResolver } from './auth/identity.js';
import { createRepoAccess } from './auth/repoAccess.js';
import { createBoss, ensureQueue, QUEUE_NAME } from './queue/boss.js';
import { createReviewQueue } from './queue/reviewQueue.js';
import { createReviewWorker, type ReviewJobData } from './queue/worker.js';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel });

const prisma = new PrismaClient();
const store = createStore(prisma);
const github = createGithub(config, { logger });
const clerk = createClerkClient({ secretKey: config.clerkSecretKey });

// The queue lives in the same Postgres, in pg-boss's own schema.
const boss = createBoss(config, logger);
const queue = createReviewQueue({ store, boss, config, logger });

async function start(): Promise<Server> {
  await boss.start();
  await ensureQueue(boss, config);

  const provider = createModelProvider(config);
  const worker = createReviewWorker({
    store,
    github,
    reviewer: createReviewer(config, {
      logger,
      provider,
      fallbackProvider: config.reviewFallbackProvider === config.modelProvider
        ? undefined
        : createModelProvider({ ...config, modelProvider: config.reviewFallbackProvider }),
    }),
    mailer: createMailer(config, { logger }),
    verifier: config.reviewVerify === 'single'
      ? createVerifier({ model: config.reviewModel, tools: false }, { provider, logger })
      : undefined,
    queue,
    config,
    logger,
  });
  const workerId = await boss.work<ReviewJobData>(
    QUEUE_NAME,
    { localConcurrency: config.reviewConcurrency, pollingIntervalSeconds: config.queuePollIntervalSeconds },
    worker,
  );
  queue.attach(workerId);

  const app = createApp({
    logger,
    store,
    webhookHandler: createWebhookHandler({ config, queue, github }),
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

  return app.listen(config.port, () => {
    logger.info({ port: config.port, concurrency: config.reviewConcurrency }, 'backend listening; review worker started');
  });
}

/**
 * Stop taking requests, let in-flight reviews finish (pg-boss waits for
 * active jobs), then close the database. A review cut off by a hard kill is
 * retried once its job expires.
 */
function shutdownOn(server: Server) {
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, 'shutting down');
    server.close();
    queue.close();
    try {
      await boss.stop({ graceful: true, timeout: 30_000 });
      await prisma.$disconnect();
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'unclean shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

start().then(shutdownOn).catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
