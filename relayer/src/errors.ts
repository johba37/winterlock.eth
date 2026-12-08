/** A request the relayer turns down, with the reason for the caller: HTTP 400 unless given. */
export class Refused extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message)
  }
}

/** The relayer can't answer now (its node, the price feed): HTTP 503. */
export class Unavailable extends Error {}
