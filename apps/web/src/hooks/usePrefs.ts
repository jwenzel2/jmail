import { DEFAULT_USER_PREFS, mergePrefs, type UserPrefs, type UserPrefsPatch } from '@jmail/shared';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import * as api from '../api/prefs';

const KEY = ['prefs'] as const;
/** Pre-server-prefs location of the page size; migrated once, then removed. */
const LEGACY_PAGE_SIZE_KEY = 'jmail.mail.pageSize';

/** The signed-in user's preferences (defaults until loaded). */
export function usePrefs(): UserPrefs {
  const { data } = useQuery({ queryKey: KEY, queryFn: api.getPrefs, staleTime: 5 * 60_000 });
  return data ?? DEFAULT_USER_PREFS;
}

/** True once the stored preferences have been fetched. */
export function usePrefsLoaded(): boolean {
  return useQuery({ queryKey: KEY, queryFn: api.getPrefs, staleTime: 5 * 60_000 }).isSuccess;
}

/** Returns a function that saves a partial update, applied optimistically. */
export function useUpdatePrefs(): (patch: UserPrefsPatch) => void {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: api.updatePrefs,
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: KEY });
      const previous = qc.getQueryData<UserPrefs>(KEY);
      qc.setQueryData<UserPrefs>(KEY, mergePrefs(previous ?? DEFAULT_USER_PREFS, patch));
      return { previous };
    },
    onError: (_err, _patch, context) => {
      if (context?.previous) qc.setQueryData(KEY, context.previous);
      notifications.show({ color: 'red', message: 'Could not save your settings.' });
    },
    onSuccess: (prefs) => qc.setQueryData(KEY, prefs),
  });
  const { mutate } = mutation;
  return useCallback((patch: UserPrefsPatch) => mutate(patch), [mutate]);
}

/** Moves the old localStorage page size into server prefs once. */
export function useMigrateLegacyPrefs(): void {
  const loaded = usePrefsLoaded();
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  useEffect(() => {
    if (!loaded) return;
    const raw = window.localStorage.getItem(LEGACY_PAGE_SIZE_KEY);
    if (raw === null) return;
    window.localStorage.removeItem(LEGACY_PAGE_SIZE_KEY);
    const legacy = Number(JSON.parse(raw));
    if (legacy !== prefs.mailbox.pageSize && [25, 50, 100, 200].includes(legacy)) {
      update({ mailbox: { pageSize: legacy } });
    }
  }, [loaded, prefs.mailbox.pageSize, update]);
}
