import type { FindingComment } from '../types.js';

export interface FeedbackStats {
  comments: number;
  accepted: number;
  rejected: number;
  noSignal: number;
  /** accepted / (accepted + rejected); null when neither has happened. */
  acceptanceRate: number | null;
  thumbsUp: number;
  thumbsDown: number;
  resolved: number;
}

/**
 * Whether the comments were wanted. Reactions decide: more 👍 than 👎 is
 * accepted, more 👎 is rejected. Resolving a thread nobody reacted to counts as
 * accepted, though it can also mean dismissed, so the parts are returned too.
 */
export function feedbackStats(comments: Array<Pick<FindingComment, 'thumbsUp' | 'thumbsDown' | 'resolved'>>): FeedbackStats {
  const stats: FeedbackStats = {
    comments: comments.length, accepted: 0, rejected: 0, noSignal: 0, acceptanceRate: null, thumbsUp: 0, thumbsDown: 0, resolved: 0,
  };
  for (const { thumbsUp, thumbsDown, resolved } of comments) {
    stats.thumbsUp += thumbsUp;
    stats.thumbsDown += thumbsDown;
    if (resolved) stats.resolved += 1;
    if (thumbsUp > thumbsDown || (resolved && thumbsUp + thumbsDown === 0)) stats.accepted += 1;
    else if (thumbsDown > thumbsUp) stats.rejected += 1;
    else stats.noSignal += 1;
  }
  const judged = stats.accepted + stats.rejected;
  if (judged) stats.acceptanceRate = stats.accepted / judged;
  return stats;
}
