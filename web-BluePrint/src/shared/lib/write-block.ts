import { createContext, useContext } from 'react'

/** Why the company cannot change data now, in words for the user; null while changes are allowed. Set by the section layouts. */
export const WriteBlockContext = createContext<string | null>(null)

export const useWriteBlock = () => useContext(WriteBlockContext)
