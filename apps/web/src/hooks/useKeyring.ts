import type { PgpKeyInput } from '@jmail/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../api/pgp';
import { loadPgp } from '../pgp/load';
import type { KeyInfo } from '../pgp/types';
import { forget } from '../pgp/unlocked';

const KEY = ['pgp-keys'] as const;

/** The user's own keys and their correspondents'. */
export function useKeyring() {
  return useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<KeyInfo[]> => {
      const { keys } = await api.getPgpKeys();
      // Without keys there is no reason to load OpenPGP.js.
      return keys.length ? (await loadPgp()).describeKeys(keys) : [];
    },
    staleTime: 5 * 60_000,
    // The keys are class instances, not plain data that can be merged.
    structuralSharing: false,
  });
}

export function useSaveKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ fingerprint, ...input }: PgpKeyInput & { fingerprint: string }) =>
      api.savePgpKey(fingerprint, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useDeleteKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.deletePgpKey,
    onSuccess: (_result, fingerprint) => {
      forget(fingerprint);
      return qc.invalidateQueries({ queryKey: KEY });
    },
  });
}
