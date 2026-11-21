const { App } = require('@octokit/app');
const { formatDiff, buildLineMap, splitIssues } = require('./diffLines');

if (!process.env.GITHUB_APP_ID || !process.env.GITHUB_PRIVATE_KEY) {
  console.warn("WARNING: GITHUB_APP_ID or GITHUB_PRIVATE_KEY is missing.");
}

const app = new App({
  appId: process.env.GITHUB_APP_ID,
  privateKey: process.env.GITHUB_PRIVATE_KEY?.replace(/\\n/g, '\n'),
});

async function getOctokit(installationId) {
  return await app.getInstallationOctokit(installationId);
}

async function getPRFiles(octokit, owner, repo, pull_number) {
  const route = "GET /repos/{owner}/{repo}/pulls/{pull_number}/files";
  const params = { owner, repo, pull_number, per_page: 100 };
  const files = typeof octokit.paginate === 'function'
    ? await octokit.paginate(route, params)
    : (await octokit.request(route, params)).data;
  return {
    text: formatDiff(files),
    lineMap: buildLineMap(files),
  };
}

function escapeMd(value) {
  return String(value || '').replace(/\|/g, '\\|');
}

function issueBullet(issue) {
  const severity = String(issue.severity || 'suggestion').toUpperCase();
  const where = issue.file ? `\`${issue.file}:${issue.line || '?'}\`` : 'general';
  return `- **[${severity}]** ${where} ${escapeMd(issue.message)}`;
}

async function postIssueComment(octokit, owner, repo, pull_number, body) {
  await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
    owner,
    repo,
    issue_number: pull_number,
    body,
  });
}

/**
 * Post a summary and inline comments. Findings whose line is not in the diff
 * stay in the summary so one bad line number cannot drop the whole review.
 */
async function postReviewComments(octokit, owner, repo, pull_number, commit_id, reviewData, lineMap) {
  const { inline, unmet } = splitIssues(reviewData.issues, lineMap);
  const unmetNote = unmet.length
    ? `\n\n**Could not attach these to a changed line:**\n${unmet.map(issueBullet).join('\n')}`
    : '';

  if (reviewData.summary) {
    await postIssueComment(
      octokit,
      owner,
      repo,
      pull_number,
      `### AI Code Review Summary\n**Verdict:** ${reviewData.verdict}\n\n${reviewData.summary}${unmetNote}`
    );
  }

  if (inline.length === 0) return;

  const comments = inline.map((issue) => ({
    path: issue.file,
    line: issue.line,
    body: `**[${String(issue.severity || 'suggestion').toUpperCase()}]** ${issue.message}`,
  }));

  let event = 'COMMENT';
  if (reviewData.verdict === 'APPROVE') event = 'APPROVE';
  if (reviewData.verdict === 'REQUEST_CHANGES') event = 'REQUEST_CHANGES';

  try {
    await octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
      owner,
      repo,
      pull_number,
      commit_id,
      event,
      comments,
    });
  } catch (err) {
    console.error("Failed to post inline PR review. Posting the findings as a comment.", err.message);
    await postIssueComment(
      octokit,
      owner,
      repo,
      pull_number,
      `Inline comments could not be posted on this commit. Findings:\n\n${inline.map(issueBullet).join('\n')}`
    );
  }
}

module.exports = {
  app,
  getOctokit,
  getPRFiles,
  postReviewComments,
};
