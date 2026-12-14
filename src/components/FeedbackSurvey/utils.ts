/**
 * Shared types for the feedback survey components.
 */

/** A user's answer to a feedback survey. */
export type FeedbackSurveyResponse = 'dismissed' | 'bad' | 'fine' | 'good'

/** Which survey is being shown. */
export type FeedbackSurveyType = 'session' | 'memory' | 'post_compact'
