export interface ProfileHostTarget {
  host: string;
  addresses: string[];
}

export interface ProfileEndpoint {
  host: string;
  address: string;
}

/**
 * Spread each protocol's profiles across all healthy Worker gateways first,
 * then rotate through DNS-resolved IPs for that gateway. The TLS SNI/Host
 * remains the hostname even when the TCP destination is an IP literal.
 */
export function selectProfileEndpoint(
  targets: readonly ProfileHostTarget[],
  profileIndex: number,
  protocolOffset = 0
): ProfileEndpoint {
  if (!Array.isArray(targets) || targets.length === 0) throw new TypeError("NO_PROFILE_HOST_TARGETS");
  if (!Number.isInteger(profileIndex) || profileIndex < 0) throw new TypeError("INVALID_PROFILE_INDEX");
  if (!Number.isInteger(protocolOffset) || protocolOffset < 0) throw new TypeError("INVALID_PROTOCOL_OFFSET");
  const target = targets[profileIndex % targets.length];
  const addresses = [...new Set([target.host, ...(target.addresses || [])])];
  if (!target.host || addresses.length === 0) throw new TypeError("INVALID_PROFILE_HOST_TARGET");
  const addressIndex = (protocolOffset + Math.floor(profileIndex / targets.length)) % addresses.length;
  return { host: target.host, address: addresses[addressIndex] };
}
