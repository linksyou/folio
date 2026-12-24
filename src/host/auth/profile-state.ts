import type { AuthStatus, Profile } from "../../shared/protocol.js";
import { SHARING_SCOPE } from "./oauth.js";
import type { StoredAuthState, StoredProfile } from "./types.js";

export function activeProfile(state: StoredAuthState): StoredProfile | undefined {
  return state.profiles.find((profile) => profile.id === state.activeProfileId);
}

function publicProfile(profile: StoredProfile): Profile {
  return { id: profile.id, label: profile.label, ...(profile.email ? { email: profile.email } : {}) };
}

export function publicStatus(state: StoredAuthState): AuthStatus {
  const selected = activeProfile(state);
  const profiles = state.profiles.map(publicProfile);
  if (!selected) return { state: "signed_out", profiles, planEnabled: false };
  return {
    state: selected.state,
    profile: publicProfile(selected),
    profiles,
    planEnabled: selected.state === "signed_in"
      && Boolean(selected.credentials)
      && selected.scopes.includes(SHARING_SCOPE),
  };
}

export function clearCredentials(profile: StoredProfile, state: "signed_out" | "needs_login"): StoredProfile {
  const { credentials: _credentials, idToken: _idToken, pendingRefresh: _pending, ...metadata } = profile;
  return { ...metadata, state, scopes: [], savedAt: new Date().toISOString() };
}

export function refreshTime(value: string | number | undefined): number {
  if (typeof value === "number") return value * 1_000;
  if (typeof value === "string") return Date.parse(value);
  return 0;
}
