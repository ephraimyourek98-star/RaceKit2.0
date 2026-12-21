declare module '@garmin/fitsdk' {
  export class Stream {
    static fromByteArray(bytes: number[] | Uint8Array): Stream;
    static fromBuffer(buffer: Buffer | Uint8Array): Stream;
    static fromArrayBuffer(arrayBuffer: ArrayBuffer): Stream;
  }

  export interface FitReadOptions {
    applyScaleAndOffset?: boolean;
    expandSubFields?: boolean;
    expandComponents?: boolean;
    convertTypesToStrings?: boolean;
    convertDateTimesToDates?: boolean;
    includeUnknownData?: boolean;
    mergeHeartRates?: boolean;
    legacyArrayMode?: boolean;
  }

  export interface FitReadResult {
    messages: Record<string, Array<Record<string, unknown>>>;
    errors: unknown[];
  }

  export class Decoder {
    constructor(stream: Stream);
    static isFIT(stream: Stream): boolean;
    isFIT(): boolean;
    checkIntegrity(): boolean;
    read(options?: FitReadOptions): FitReadResult;
  }
}
