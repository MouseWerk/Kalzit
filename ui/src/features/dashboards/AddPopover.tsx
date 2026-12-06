import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/Button";
import { Input } from "../../components/Field";
import { Icon, type IconName } from "../../components/Icon";
import { type MessageKey, useI18n } from "../../i18n/i18n";
import { useEscapeLayer } from "../../lib/layers";
import { getPanel } from "../../panels/registry";
import { Keys } from "../../shortcuts/Keys";
import { type ShortcutId, shortcutProps } from "../../shortcuts/registry";
import { useCopiedPanel } from "./panelShortcuts";
import { placePopover } from "./popoverPlacement";
import "./toolbar.css";

/** The visualizations the Add popover offers as tiles, each with its icon. */
const TILES: readonly { type: string; icon: IconName }[] = [
  { type: "timeseries", icon: "activity" },
  { type: "bar", icon: "barChart" },
  { type: "stat", icon: "stat" },
  { type: "table", icon: "table" },
  { type: "gauge", icon: "gauge" },
  { type: "piechart", icon: "pie" },
  { type: "network", icon: "network" },
  { type: "documents", icon: "code" },
];

/** What the Add popover can start; the page decides what each does. */
export interface AddActions {
  /** A new panel, of a type when one was chosen. */
  addPanel: (type?: string) => void;
  addRow: () => void;
  addLibraryPanel: () => void;
  /** Adds the copied panel (Ctrl+V). */
  pastePanel: () => void;
  /** The dashboard's settings, where variables, annotations and links are added. */
  settings: () => void;
}

/**
 * "Add" in the toolbar while editing: a button that opens a popover of visualizations as tiles,
 * then rows and text, library panels, and the variables, annotations and links of the
 * dashboard's settings. The add button at the end of the canvas opens it too (`openRequest`),
 * with focus in its search.
 */
export function AddButton({
  orgId,
  actions,
  openRequest = 0,
}: {
  /** The organization, whose copied panel the popover offers to paste. */
  orgId: string;
  actions: AddActions;
  /** Counts requests to open the popover from elsewhere on the page. */
  openRequest?: number;
}) {
  const { t } = useI18n();
  const popoverId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(openRequest);
  if (openRequest !== seen) {
    setSeen(openRequest);
    setOpen(true);
  }
  const close = (returnFocus: HTMLElement | null) => {
    setOpen(false);
    returnFocus?.focus();
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant="secondary"
        icon="plus"
        iconEnd="chevronDown"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {t("toolbar.add")}
      </Button>
      {open ? (
        <AddPopover
          id={popoverId}
          anchor={buttonRef}
          orgId={orgId}
          actions={actions}
          onClose={close}
        />
      ) : null}
    </>
  );
}

interface AddEntry {
  key: string;
  icon: IconName;
  label: string;
  hint: string;
  /** The registry's shortcut that does the same, shown beside the entry. */
  shortcut?: ShortcutId;
  onSelect: () => void;
}

/**
 * The popover under the Add button, drawn in the window (as the time picker's) so a toolbar that
 * wraps never clips it. Escape, a click outside, Tab past its ends and a change of the window's
 * width close it; the search narrows every group.
 */
function AddPopover({
  id,
  anchor,
  orgId,
  actions,
  onClose,
}: {
  id: string;
  anchor: RefObject<HTMLButtonElement | null>;
  orgId: string;
  actions: AddActions;
  /** Closes the popover, with focus to the given control when there is one. */
  onClose: (returnFocus: HTMLElement | null) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLElement>(null);
  // What had focus as the popover opened: the Add button, or the add button at the canvas' end.
  const openerRef = useRef<HTMLElement | null>(null);
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const copied = useCopiedPanel(orgId);
  const [query, setQuery] = useState("");

  // Focus goes back where it came from; to the Add button when that control is gone (or a
  // browser that does not focus a clicked button left it on the page).
  const closeToOpener = () => {
    const opener = openerRef.current;
    onClose(
      opener !== null && opener !== document.body && opener.isConnected ? opener : anchor.current,
    );
  };

  useEscapeLayer(true, closeToOpener);

  useLayoutEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    placePopover(anchor.current, ref.current);
    // The search takes focus, except on a touch screen, where it would open the soft keyboard.
    if (window.matchMedia?.("(pointer: coarse)").matches !== true) {
      searchRef.current?.focus();
    }
  }, [anchor]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        target instanceof Node &&
        ref.current?.contains(target) !== true &&
        anchor.current?.contains(target) !== true
      ) {
        onClose(null);
      }
    }
    let width = window.innerWidth;
    const onResize = () => {
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        onClose(null);
      } else {
        placePopover(anchor.current, ref.current);
      }
    };
    // A scroll outside the popover moves its button: it follows.
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node && ref.current?.contains(event.target) === true)) {
        placePopover(anchor.current, ref.current);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("resize", onResize);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [anchor, onClose]);

  // Tab past the last control (or before the first) leaves the popover and closes it.
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") {
      return;
    }
    const items = Array.from(
      ref.current?.querySelectorAll<HTMLElement>("button:not([disabled]), input") ?? [],
    );
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement === edge) {
      event.preventDefault();
      closeToOpener();
    }
  }

  const needle = query.trim().toLowerCase();
  const matches = (text: string) => needle === "" || text.toLowerCase().includes(needle);
  const run = (action: () => void) => () => {
    onClose(null);
    action();
  };
  const tiles = TILES.flatMap((tile) => {
    const plugin = getPanel(tile.type);
    return plugin === undefined ? [] : [{ ...tile, label: t(plugin.name) }];
  }).filter((tile) => matches(tile.label));
  const all: { key: string; title: MessageKey; entries: AddEntry[] }[] = [
    {
      key: "structure",
      title: "toolbar.add.structure",
      entries: [
        {
          key: "row",
          icon: "rows",
          label: t("toolbar.add.row"),
          hint: t("toolbar.add.rowHint"),
          onSelect: actions.addRow,
        },
        {
          key: "text",
          icon: "text",
          label: t("toolbar.add.text"),
          hint: t("toolbar.add.textHint"),
          onSelect: () => actions.addPanel("text"),
        },
      ],
    },
    {
      key: "reuse",
      title: "toolbar.add.reuse",
      entries: [
        {
          key: "library",
          icon: "library",
          label: t("toolbar.add.library"),
          hint: t("toolbar.add.libraryHint"),
          onSelect: actions.addLibraryPanel,
        },
        ...(copied === null
          ? []
          : [
              {
                key: "paste",
                icon: "paste" as const,
                label: t("toolbar.add.paste"),
                hint: t("toolbar.add.pasteHint", {
                  title:
                    copied.panel.title === "" ? t("dashboards.panel.untitled") : copied.panel.title,
                }),
                shortcut: "panel.paste" as const,
                onSelect: actions.pastePanel,
              },
            ]),
      ],
    },
    {
      key: "dashboard",
      title: "toolbar.add.dashboard",
      entries: [
        {
          key: "variable",
          icon: "filter",
          label: t("toolbar.add.variable"),
          hint: t("toolbar.add.variableHint"),
          onSelect: actions.settings,
        },
        {
          key: "annotations",
          icon: "flag",
          label: t("toolbar.add.annotations"),
          hint: t("toolbar.add.annotationsHint"),
          onSelect: actions.settings,
        },
        {
          key: "link",
          icon: "link",
          label: t("toolbar.add.link"),
          hint: t("toolbar.add.linkHint"),
          onSelect: actions.settings,
        },
      ],
    },
  ];
  const groups = all
    .map((group) => ({
      ...group,
      entries: group.entries.filter((e) => matches(`${e.label} ${e.hint}`)),
    }))
    .filter((group) => group.entries.length > 0);

  return createPortal(
    <section
      ref={ref}
      className="dash-add"
      id={id}
      role="dialog"
      aria-label={t("toolbar.add")}
      onKeyDown={onKeyDown}
    >
      <label className="visually-hidden" htmlFor={searchId}>
        {t("toolbar.add.search")}
      </label>
      <div className="time-picker__search">
        <Icon name="search" />
        <Input
          ref={searchRef}
          id={searchId}
          type="search"
          placeholder={t("toolbar.add.search")}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          autoComplete="off"
        />
      </div>
      {tiles.length === 0 ? null : (
        <>
          <p className="dash-add__heading">{t("toolbar.add.visualization")}</p>
          <div className="dash-add__tiles">
            {tiles.map((tile) => (
              <button
                key={tile.type}
                type="button"
                className="dash-add__tile"
                onClick={run(() => actions.addPanel(tile.type))}
              >
                <Icon name={tile.icon} />
                <span className="truncate" title={tile.label}>
                  {tile.label}
                </span>
              </button>
            ))}
            {needle === "" ? (
              <button
                type="button"
                className="dash-add__tile"
                onClick={run(() => actions.addPanel())}
              >
                <Icon name="more" />
                <span className="truncate" title={t("toolbar.add.all")}>
                  {t("toolbar.add.all")}
                </span>
              </button>
            ) : null}
          </div>
        </>
      )}
      {groups.map((group) => (
        <div key={group.key} className="dash-add__group">
          <p className="dash-add__heading">{t(group.title)}</p>
          <ul className="dash-add__list">
            {group.entries.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  className="dash-add__entry"
                  {...(entry.shortcut === undefined ? {} : shortcutProps(entry.shortcut))}
                  onClick={run(entry.onSelect)}
                >
                  <Icon name={entry.icon} />
                  <span className="dash-add__entry-text">
                    <span className="dash-add__entry-label">{entry.label}</span>
                    <span className="dash-add__entry-hint">{entry.hint}</span>
                  </span>
                  {entry.shortcut === undefined ? null : (
                    <Keys id={entry.shortcut} className="dash-add__entry-key" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {tiles.length === 0 && groups.length === 0 ? (
        <p className="dash-add__empty" role="status">
          {t("toolbar.add.noMatch")}
        </p>
      ) : null}
    </section>,
    anchor.current?.closest("main") ?? document.body,
  );
}
