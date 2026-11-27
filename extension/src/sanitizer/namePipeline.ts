import type { SanitizedSnapshot } from "../shared/types";
import { collectSnapshot, type SanitizerOptions } from "./domSanitizer";
import { hasCachedNameSpans, setNameSpans, withRecording } from "./nameCache";
import { predictNamesBatch, type NameModelConfig } from "./nameModelRunner";

export interface Pass1Result {
  snapshot: SanitizedSnapshot;
  uncachedStrings: string[];
  totalRecorded: number;
}

/** Pass 1 of the two-pass DOM scan: records candidate strings not yet cached in nameCache. */
export function collectUnprimedStrings(options: Partial<SanitizerOptions> = {}): Pass1Result {
  const { result, strings } = withRecording(() => collectSnapshot(options));
  const uncachedStrings = strings.filter((s) => !hasCachedNameSpans(s));
  return {
    snapshot: result,
    uncachedStrings,
    totalRecorded: strings.length,
  };
}

/**
 * Full in-process two-pass DOM sanitization with real local NameNet ONNX inference.
 * Fails closed: any model loading or inference error propagates rather than silently skipping NER.
 */
export async function collectSnapshotWithNameNet(
  options: Partial<SanitizerOptions> = {},
  modelConfig: NameModelConfig = {}
): Promise<{ snapshot: SanitizedSnapshot; inferredCount: number }> {
  const { uncachedStrings } = collectUnprimedStrings(options);
  let inferredCount = 0;

  if (uncachedStrings.length > 0) {
    const predictions = await predictNamesBatch(uncachedStrings, modelConfig);
    for (const [text, spans] of predictions.entries()) {
      setNameSpans(text, spans);
    }
    inferredCount = uncachedStrings.length;
  }

  return {
    snapshot: collectSnapshot(options),
    inferredCount,
  };
}
