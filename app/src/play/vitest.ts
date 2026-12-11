// 'vitest' on the play server (vite.play.config.ts): the stand-ins in test/ stub fetch through vi.
export const vi = {
  stubGlobal(name: string, value: unknown) {
    Object.assign(globalThis, { [name]: value })
  },
}
