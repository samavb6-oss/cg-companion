export type OnDeviceSpeechOptions = {
  langs: string[];
  processLocally: true;
  quality: "dictation";
};

/** Accept a BCP 47 language tag before passing it to the browser speech API. */
export function isValidSpeechLanguageTag(language: string): boolean {
  return /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language.trim());
}

/** Build options that explicitly forbid remote speech recognition. */
export function createOnDeviceSpeechOptions(language: string): OnDeviceSpeechOptions {
  const normalized = language.trim();
  if (!isValidSpeechLanguageTag(normalized)) {
    throw new Error("A valid BCP 47 language tag is required.");
  }
  return { langs: [normalized], processLocally: true, quality: "dictation" };
}
