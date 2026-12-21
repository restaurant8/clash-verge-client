import { createContext, use } from 'react'

import { createDelayDisplay } from '@/services/delay'

// A scale change also updates already visible nodes without another speed test.
export const DelayDisplayContext = createContext(createDelayDisplay())
export const useDelayDisplay = () => use(DelayDisplayContext)
