import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useI18n } from "../i18n/i18n";
import { showErrorToast } from "../lib/toasts";
import { pinsQuery, setPinned } from "./homeApi";
import { apiErrorText } from "./shellErrors";

/** Whether the dashboard is pinned to the sidebar, and a toggle that pins it or takes it off. */
export interface DashboardPin {
  pinned: boolean;
  /** While a change is on its way. */
  pending: boolean;
  toggle: () => void;
}

/**
 * Pins the dashboard to the sidebar or takes it off, for the toolbar's "Pin to sidebar" entry
 * (a checkbox in its menu). `undefined` until the pins are loaded.
 */
export function useDashboardPin(orgId: string, dashboardId: string): DashboardPin | undefined {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const pins = useQuery(pinsQuery(orgId));
  const change = useMutation({
    mutationFn: (next: boolean) => setPinned(orgId, dashboardId, next),
    onError: (error) => showErrorToast(apiErrorText(t, error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: pinsQuery(orgId).queryKey }),
  });
  if (pins.data === undefined) {
    return undefined;
  }
  const pinned = pins.data.items.some((entry) => entry.id === dashboardId);
  return {
    pinned,
    pending: change.isPending,
    toggle: () => {
      if (!change.isPending) {
        change.mutate(!pinned);
      }
    },
  };
}
