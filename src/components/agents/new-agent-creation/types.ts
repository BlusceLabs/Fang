/**
 * Shared state for the "create new agent" wizard.
 */
import type { AgentColorName } from '../../../tools/AgentTool/agentColorManager.js'
import type { AgentMemoryScope } from '../../../tools/AgentTool/agentMemory.js'
import type { SettingSource } from '../../../utils/settings/constants.js'

/** A generated agent returned by generateAgent(). */
export type GeneratedAgent = {
  identifier: string
  whenToUse: string
  systemPrompt: string
}

/** The agent draft assembled at the end of the wizard. */
export type WizardAgentDraft = {
  agentType: string
  whenToUse: string
  getSystemPrompt: () => string
  tools?: string[]
  model?: string
  color?: AgentColorName
  memory?: AgentMemoryScope
  source: SettingSource
}

/** Data collected across the create-agent wizard steps. */
export type AgentWizardData = {
  /** Whether the user chose to generate the agent or configure it manually. */
  method?: 'generate' | 'manual'
  agentType?: string
  whenToUse?: string
  systemPrompt?: string
  selectedTools?: string[]
  selectedModel?: string
  selectedColor?: AgentColorName
  selectedMemory?: AgentMemoryScope
  /** Prompt used to generate the agent. */
  generationPrompt?: string
  /** Agent produced by generation. */
  generatedAgent?: GeneratedAgent
  /** Whether generation is currently in flight. */
  isGenerating?: boolean
  /** Whether the agent was generated rather than hand-written. */
  wasGenerated?: boolean
  /** Where the agent file will be saved. */
  location?: SettingSource
  /** Draft ready for confirmation. */
  finalAgent?: WizardAgentDraft
}
