import type { AdminAliasUpdate } from '@jmail/shared';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as aliases from '../api/aliases';

export const useMyAliases = () =>
  useQuery({ queryKey: ['aliases', 'mine'], queryFn: aliases.getMyAliases });

export const useAllAliases = () =>
  useQuery({ queryKey: ['aliases', 'all'], queryFn: aliases.getAllAliases });

/** Runs a change, then refreshes both lists: an admin's edit can affect their own. */
function useAliasMutation<Input>(mutationFn: (input: Input) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => qc.invalidateQueries({ queryKey: ['aliases'] }),
    onError: (err: Error) => notifications.show({ color: 'red', message: err.message }),
  });
}

export const useCreateMyAlias = () => useAliasMutation(aliases.createMyAlias);
export const useSetMyAliasEnabled = () =>
  useAliasMutation((v: { id: string; enabled: boolean }) =>
    aliases.setMyAliasEnabled(v.id, v.enabled),
  );
export const useDeleteMyAlias = () => useAliasMutation(aliases.deleteMyAlias);

export const useCreateAlias = () => useAliasMutation(aliases.createAlias);
export const useUpdateAlias = () =>
  useAliasMutation((v: { id: string; patch: AdminAliasUpdate }) =>
    aliases.updateAlias(v.id, v.patch),
  );
export const useDeleteAlias = () => useAliasMutation(aliases.deleteAlias);
