const ZERO_WIDTH_SPACE = '​';

// Code fences and inline code spans; text inside them is never a mention.
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;

// @login or @org/team, not preceded by a word character (so emails survive).
const MENTION = /(^|[^\w@`/.-])@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\/[A-Za-z0-9_.-]+)?)/g;

/**
 * Model output is posted to GitHub as the bot. A zero-width space after "@"
 * keeps text readable but stops GitHub from notifying real users or teams.
 */
function neutralizeMentions(text) {
  if (typeof text !== 'string') return '';
  return text
    .split(CODE)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(MENTION, `$1@${ZERO_WIDTH_SPACE}$2`)))
    .join('');
}

/**
 * The diff is written by the PR author, so it is untrusted input to the model.
 * Wrap it in tags the system prompt refers to, and defuse any closing tag
 * inside it so the author can't end the block early.
 */
function wrapUntrustedDiff(diff) {
  const safe = String(diff ?? '').replace(/<\/untrusted_diff\s*>/gi, '<\\/untrusted_diff>');
  return `<untrusted_diff>\n${safe}\n</untrusted_diff>`;
}

module.exports = { neutralizeMentions, wrapUntrustedDiff };
