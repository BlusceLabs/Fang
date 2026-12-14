/**
 * Types for the interactive wizard framework.
 */
import type { ComponentType, ReactNode } from 'react'

/** Value shared with wizard steps through the wizard context. */
export type WizardContextValue<
  T extends Record<string, unknown> = Record<string, unknown>,
> = {
  /** Zero-based index of the current step. */
  currentStepIndex: number
  /** Total number of steps in the wizard. */
  totalSteps: number
  /** Data collected across steps. */
  wizardData: T
  /** Replace the shared wizard data. */
  setWizardData: (data: T) => void
  /** Merge updates into the shared wizard data. */
  updateWizardData: (updates: Partial<T>) => void
  /** Move to the next step (or complete the wizard on the last step). */
  goNext: () => void
  /** Move back, honoring navigation history. */
  goBack: () => void
  /** Jump to a specific step index. */
  goToStep: (index: number) => void
  /** Cancel the wizard. */
  cancel: () => void
  /** Optional wizard title. */
  title?: string
  /** Whether to show the step counter. */
  showStepCounter: boolean
}

/** A component rendered as one step of a wizard. */
export type WizardStepComponent = ComponentType

/** Props accepted by WizardProvider. */
export type WizardProviderProps<
  T extends Record<string, unknown> = Record<string, unknown>,
> = {
  children?: ReactNode
  /** Steps rendered in order. */
  steps: WizardStepComponent[]
  /** Initial shared data. */
  initialData?: T
  /** Called when the wizard finishes. */
  onComplete: (data: T) => void
  /** Called when the wizard is cancelled. */
  onCancel?: () => void
  /** Optional wizard title. */
  title?: string
  /** Whether to show the step counter (default true). */
  showStepCounter?: boolean
}
