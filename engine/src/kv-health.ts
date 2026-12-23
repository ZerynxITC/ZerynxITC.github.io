export interface KVReadBinding {
  get(key: string): Promise<string | null>;
}

/**
 * Verify that a configured KV namespace can be reached without mutating
 * production data. A missing key is a healthy read; a rejected read is not.
 */
export async function probeKV(binding?: KVReadBinding): Promise<boolean> {
  if (!binding) return false;
  try {
    await binding.get("__zerynx_health_probe__");
    return true;
  } catch {
    return false;
  }
}
