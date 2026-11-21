const express = require('express');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

// undefined means "invalid"; null means "clear the alert email".
function parseAlertEmail(value) {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > MAX_EMAIL_LENGTH || !EMAIL.test(trimmed)) return undefined;
  return trimmed;
}

function profile(user) {
  return { githubLogin: user.githubLogin, alertEmail: user.alertEmail ?? null };
}

function createMeRouter({ store, resolveIdentity }) {
  const router = express.Router();

  router.get('/me', (req, res) => res.json(profile(req.user)));

  router.patch('/me', async (req, res) => {
    const alertEmail = parseAlertEmail(req.body?.alertEmail);
    if (alertEmail === undefined) return res.status(400).json({ error: 'invalid_email' });
    const updated = await store.updateAlertEmail(req.user.clerkId, alertEmail);
    resolveIdentity.forget(req.clerkUserId);
    return res.json(profile(updated));
  });

  return router;
}

module.exports = { createMeRouter, parseAlertEmail };
