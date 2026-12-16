import { useEffect, useState } from 'react'
import {
  type FangAILimits,
  currentLimits,
  statusListeners,
} from './claudeAiLimits.js'

export function useFangAiLimits(): FangAILimits {
  const [limits, setLimits] = useState<FangAILimits>({ ...currentLimits })

  useEffect(() => {
    const listener = (newLimits: FangAILimits) => {
      setLimits({ ...newLimits })
    }
    statusListeners.add(listener)

    return () => {
      statusListeners.delete(listener)
    }
  }, [])

  return limits
}
