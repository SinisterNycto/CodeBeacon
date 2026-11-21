const { App } = require('@octokit/app');
const { formatDiff, buildLineMap, splitIssues } = require('./diffLines');
const { neutralizeMentions } = require('./safety');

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
    body: neutralizeMentions(body),
  });
}

/**
 * Post a summary and inline comments. Findings whose line is not in the diff
 * stay in the summary so one bad line number cannot drop the whole review.
 *
 * The review is always a COMMENT: the verdict comes from a model reading
 * author-controlled text, so it must never approve or block a merge.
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
    body: neutralizeMentions(`**[${String(issue.severity || 'suggestion').toUpperCase()}]** ${issue.message}`),
  }));

  try {
    await octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
      owner,
      repo,
      pull_number,
      commit_id,
      event: 'COMMENT',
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

function splitRepo(repoFullName) {
  const [owner, repo] = String(repoFullName).split('/');
  return { owner, repo };
}

/**
 * Everything that talks to GitHub as our app. `app` can be injected in tests.
 */
function createGithub({ githubAppId, githubPrivateKey }, { app } = {}) {
  const githubApp = app ?? new App({ appId: githubAppId, privateKey: githubPrivateKey });

  async function getOctokit(installationId) {
    return githubApp.getInstallationOctokit(installationId);
  }

  // Uses the installation token, so it works for any user without needing
  // their own GitHub token. GitHub answers admin/write/read/none.
  async function canRead(installationId, repoFullName, login) {
    const octokit = await getOctokit(installationId);
    try {
      const { data } = await octokit.request(
        'GET /repos/{owner}/{repo}/collaborators/{username}/permission',
        { ...splitRepo(repoFullName), username: login }
      );
      return data.permission !== 'none';
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
  }

  async function installationIdFor(repoFullName) {
    try {
      const { data } = await githubApp.octokit.request(
        'GET /repos/{owner}/{repo}/installation',
        splitRepo(repoFullName)
      );
      return data.id;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  return { getOctokit, getPRFiles, postReviewComments, canRead, installationIdFor };
}

// Temporary default instance for webhook.js until it takes its dependencies
// as arguments.
let defaultGithub;
function getOctokit(installationId) {
  if (!defaultGithub) {
    const { loadConfig } = require('./config');
    defaultGithub = createGithub(loadConfig());
  }
  return defaultGithub.getOctokit(installationId);
}

module.exports = {
  createGithub,
  getOctokit,
  getPRFiles,
  postReviewComments,
};
