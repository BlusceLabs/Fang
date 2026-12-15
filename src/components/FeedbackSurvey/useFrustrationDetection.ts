/**
 * Frustration detection for the transcript-sharing prompt (ant-only).
 *
 * Watches the conversation for signs of user frustration (repeated failures,
 * angry phrasing, interrupts) and, when detected, asks whether to share the
 * transcript for feedback.
 */
import { useMemo, useState } from 'react'
import type { Message } from '../../types/message.js'
import type { TranscriptShareResponse } from './TranscriptSharePrompt.js'

/** State of the frustration-triggered prompt. */
export type FrustrationDetectionState = 'closed' | 'transcript_prompt'

export type FrustrationDetectionResult = {
  state: FrustrationDetectionState
  handleTranscriptSelect: (selected: TranscriptShareResponse) => void
}

const FRUSTRATION_PATTERNS: RegExp[] = [
  /\b(?:this|that|it) (?:is|'s|was) (?:broken|wrong|stupid|useless|garbage)\b/i,
  /\b(?:still|again) (?:not|doesn't|does not|isn't|is not) (?:work|working|right)\b/i,
  /\bwhy (?:doesn't|does not|didn't|did not|isn't|is not) (?:this|it|that) work\b/i,
  /\b(?:wtf|what the (?:hell|fuck))\b/i,
  /\b(?:damn|dammit|fuck|fucking|shit|bullshit)\b/i,
  /\b(?:you|it) (?:keep|keeps) (?:failing|breaking|doing)\b/i,
  /\b(?:stop|quit) (?:doing|trying|breaking)\b/i,
  /\bnot what i (?:asked|wanted)\b/i,
]

const INTERRUPT_MARKERS = [
  'Request interrupted by user',
  'Request interrupted by user for tool use',
]

/** How many frustration signals are needed to trigger the prompt. */
const SIGNAL_THRESHOLD = 2

function countSignals(messages: Message[]): number {
  let signals = 0
  for (const message of messages) {
    if (message.type === 'user') {
      const content = message.message.content
      const text =
        typeof content === 'string'
          ? content
          : content
              .map(block => (block.type === 'text' ? block.text : ''))
              .join('\n')
      if (INTERRUPT_MARKERS.some(marker => text.includes(marker))) {
        signals++
      } else if (FRUSTRATION_PATTERNS.some(pattern => pattern.test(text))) {
        signals++
      }
    }
  }
  return signals
}

/**
 * Detect frustration in the conversation.
 *
 * @param messages conversation so far
 * @param isLoading a request is in flight
 * @param hasActivePrompt the user is typing
 * @param surveyOpen another survey is already showing
 */
export function useFrustrationDetection(
  messages: Message[],
  isLoading: boolean,
  hasActivePrompt: boolean,
  surveyOpen: boolean,
): FrustrationDetectionResult {
  const [dismissed, setDismissed] = useState(false)
  const [optedOut, setOptedOut] = useState(false)

  const signalCount = useMemo(() => countSignals(messages), [messages])

  const state: FrustrationDetectionState =
    !dismissed &&
    !optedOut &&
    !surveyOpen &&
    !isLoading &&
    !hasActivePrompt &&
    signalCount >= SIGNAL_THRESHOLD
      ? 'transcript_prompt'
      : 'closed'

  return {
    state,
    handleTranscriptSelect(selected: TranscriptShareResponse) {
      setDismissed(true)
      if (selected === 'dont_ask_again') {
        setOptedOut(true)
      }
    },
  }
}
