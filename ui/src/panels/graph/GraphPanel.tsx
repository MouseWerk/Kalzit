import { useI18n } from "../../i18n/i18n";
import { usePanelHost } from "../host";
import type { PanelGraph } from "../types";
import { GraphPanelBody, type GraphPanelProps } from "./GraphPanelBody";
import { GraphState } from "./GraphState";
import { useExplorer } from "./useExplorer";

/**
 * The network and hierarchy panels: a graph drawn with WebGL, the same graph as tables for
 * screen readers (and where WebGL is missing), selection with the side sheet, pins, the explorer,
 * the time slider and graph metrics. The explorer needs the organization; elsewhere the panel
 * draws what it has.
 */
export function GraphPanel(props: GraphPanelProps) {
  const { t } = useI18n();
  const host = usePanelHost();
  const graphs = props.graphs ?? [];
  if (graphs.length === 0) {
    return (
      <GraphState icon="network" empty>
        {t("dashboards.panels.empty.noData")}
      </GraphState>
    );
  }
  if (host.orgId !== undefined) {
    return <ExplorerGraphPanel {...props} graphs={graphs} orgId={host.orgId} />;
  }
  return <GraphPanelBody {...props} graphs={graphs} explorer={null} />;
}

function ExplorerGraphPanel(
  props: GraphPanelProps & { graphs: readonly PanelGraph[]; orgId: string },
) {
  const explorer = useExplorer(
    props.orgId,
    props.graphs,
    props.timeRange,
    props.options.expandLimit,
  );
  return <GraphPanelBody {...props} explorer={explorer} />;
}
