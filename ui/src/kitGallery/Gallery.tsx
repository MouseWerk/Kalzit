import { type ReactNode, useRef, useState } from "react";
import { Avatar } from "../components/Avatar";
import { Badge, BadgeItem, BadgeList } from "../components/Badge";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { Button, LinkButton } from "../components/Button";
import { Card, CardBody, CardGrid } from "../components/Card";
import { Checkbox } from "../components/Checkbox";
import { ContextMenu, useContextMenu, withTrigger } from "../components/ContextMenu";
import { CutText } from "../components/CutText";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { Disclosure } from "../components/Disclosure";
import { Drawer } from "../components/Drawer";
import { EmptyState } from "../components/EmptyState";
import { Field, Input, NativeSelect, Textarea } from "../components/Field";
import { FigureTile, FigureTiles } from "../components/FigureTile";
import { FormAlert } from "../components/FormAlert";
import { Hint } from "../components/Hint";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Kbd } from "../components/Kbd";
import { List, Row } from "../components/List";
import { LabelledSelect, ListSearch, ListToolbar, ListToolbarEnd } from "../components/ListToolbar";
import { Menu, MenuEntries, type MenuEntry } from "../components/Menu";
import { Notice } from "../components/Notice";
import { Pagination } from "../components/Pagination";
import { Popover } from "../components/Popover";
import { Progress } from "../components/Progress";
import { QueryPreview } from "../components/QueryPreview";
import { SegmentedControl } from "../components/SegmentedControl";
import { Select } from "../components/Select";
import { Skeleton } from "../components/Skeleton";
import { Switch } from "../components/Switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type TableSort,
} from "../components/Table";
import { TabPanel, Tabs } from "../components/Tabs";
import { Tag } from "../components/Tag";
import { TextField } from "../components/TextField";
import { ToolbarMenu } from "../components/ToolbarMenu";
import { showErrorToast, showToast } from "../lib/toasts";
import "./kitGallery.css";

/**
 * The kit gallery (board KitCss087, frame 13): every component of components/ in every variant and
 * state, so the visual comparison sees what the screens of the app do not show at one time:
 * hover and focus (taken by e2e/visual/kitGallery.visual.ts), open and closed, disabled,
 * selected, error, a table stacked on a phone, sorting, a popover, a drawer, the ends of the
 * pagination. Only the development server and a build with KALZIT_KIT_GALLERY=1 have this page.
 *
 * The gallery is plain on purpose: components only, no raw kit classes, the page's own classes for
 * the layout. The e2e step names (the group ids and the labels the steps click) are in
 * e2e/visual/kitGallery.ts.
 */

/** A group of the page: the unit of a picture. */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="kit-gallery__group" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="kit-gallery__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** One component or state with the name of what it shows. */
function Case({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="kit-gallery__case">
      <p className="kit-gallery__caption">{name}</p>
      <div className="kit-gallery__row">{children}</div>
    </div>
  );
}

function Buttons() {
  return (
    <Group id="kit-buttons" title="Buttons and links">
      <Case name="Button, medium">
        <Button variant="primary">Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="ghost-danger">Ghost danger</Button>
        <Button variant="link">Link</Button>
      </Case>
      <Case name="Button, small">
        <Button variant="primary" size="small">
          Primary
        </Button>
        <Button variant="secondary" size="small">
          Secondary
        </Button>
        <Button variant="ghost" size="small">
          Ghost
        </Button>
        <Button variant="danger" size="small">
          Danger
        </Button>
      </Case>
      <Case name="Button, disabled">
        <Button variant="primary" disabled>
          Primary
        </Button>
        <Button variant="secondary" disabled>
          Secondary
        </Button>
        <Button variant="ghost" disabled>
          Ghost
        </Button>
        <Button variant="danger" disabled>
          Danger
        </Button>
      </Case>
      <Case name="Button, with icons and loading">
        <Button variant="primary" icon="plus">
          New
        </Button>
        <Button variant="secondary" iconEnd="arrowRight">
          Next
        </Button>
        <Button variant="secondary" loading>
          Saving
        </Button>
      </Case>
      <Case name="LinkButton">
        <LinkButton variant="primary" href="#kit-buttons">
          Primary link
        </LinkButton>
        <LinkButton variant="secondary" href="#kit-buttons">
          Secondary link
        </LinkButton>
      </Case>
      <Case name="IconButton">
        <IconButton icon="edit" label="Edit" />
        <IconButton icon="trash" label="Delete" />
        <IconButton icon="more" label="More" disabled />
        <IconButton icon="plus" label="New" text="New" />
      </Case>
    </Group>
  );
}

function Fields() {
  const [name, setName] = useState("Sales");
  const [broken, setBroken] = useState("not a number");
  return (
    <Group id="kit-fields" title="Fields">
      <Case name="Field with Input">
        <Field label="Name" hint="Shown in lists.">
          <Input value="Sales" readOnly />
        </Field>
        <Field label="Query" hint="Monospace.">
          <Input mono value="SELECT 1" readOnly />
        </Field>
      </Case>
      <Case name="Field, required, error, read only value">
        <Field label="Port" required error="Enter a number between 1 and 65535.">
          <Input value="99999" readOnly />
        </Field>
        <Field label="Created" readOnlyValue>
          18 Jun 2025
        </Field>
      </Case>
      <Case name="Input, disabled, Textarea, NativeSelect">
        <Field label="Disabled">
          <Input value="Cannot change" disabled />
        </Field>
        <Field label="Notes">
          <Textarea rows={3} defaultValue="Several lines of notes." />
        </Field>
        <Field label="Kind">
          <NativeSelect defaultValue="b">
            <option value="a">Alpha</option>
            <option value="b">Beta</option>
          </NativeSelect>
        </Field>
      </Case>
      <Case name="TextField">
        <TextField label="Title" value={name} onValueChange={setName} hint="Up to 80 characters." />
        <TextField label="Amount" value={broken} onValueChange={setBroken} error="Not a number." />
      </Case>
      <Case name="Hint and FormAlert">
        <Hint>A quiet line that explains the field above it.</Hint>
        <FormAlert>The form could not be saved.</FormAlert>
      </Case>
    </Group>
  );
}

function Choices() {
  const [checked, setChecked] = useState(true);
  const [on, setOn] = useState(true);
  const [mode, setMode] = useState("list");
  const [pick, setPick] = useState("b");
  return (
    <Group id="kit-choices" title="Choices">
      <Case name="Checkbox: off, on, mixed, disabled, with description">
        <Checkbox label="Off" checked={false} readOnly />
        <Checkbox label="On" checked={checked} onChange={() => setChecked(!checked)} />
        <Checkbox label="Mixed" checked={false} indeterminate readOnly />
        <Checkbox label="Disabled" checked disabled readOnly />
        <Checkbox
          label="With text"
          description="A second, quieter line."
          checked={false}
          readOnly
        />
      </Case>
      <Case name="Switch: off, on, disabled">
        <Switch aria-label="Off" checked={false} readOnly />
        <Switch aria-label="On" checked={on} onChange={() => setOn(!on)} />
        <Switch aria-label="Disabled on" checked disabled readOnly />
        <Switch aria-label="Disabled off" checked={false} disabled readOnly />
      </Case>
      <Case name="SegmentedControl: selected, disabled option">
        <div className="kit-gallery__cell">
          <SegmentedControl
            label="View"
            value={mode}
            onChange={setMode}
            options={[
              { value: "list", label: "List" },
              { value: "tiles", label: "Tiles" },
              { value: "map", label: "Map", disabled: true },
            ]}
          />
        </div>
        <div className="kit-gallery__cell">
          <SegmentedControl
            label="Locked"
            value="list"
            disabled
            onChange={() => undefined}
            options={[
              { value: "list", label: "List" },
              { value: "tiles", label: "Tiles" },
            ]}
          />
        </div>
      </Case>
      <Case name="Select: closed, disabled">
        <Select value={pick} onChange={setPick} aria-label="Kind">
          <option value="a">Alpha</option>
          <option value="b">Beta</option>
          <option value="c">Gamma</option>
        </Select>
        <Select value="a" onChange={() => undefined} disabled aria-label="Disabled kind">
          <option value="a">Alpha</option>
        </Select>
      </Case>
    </Group>
  );
}

const MENU_ENTRIES: readonly MenuEntry[] = [
  { key: "open", label: "Open", icon: "star", onSelect: () => undefined },
  { key: "copy", label: "Copy link", icon: "copy", onSelect: () => undefined },
  {
    key: "gone",
    label: "Not allowed",
    disabled: true,
    reason: "Needs the editor role.",
    onSelect: () => undefined,
  },
  { kind: "separator", key: "s1" },
  { kind: "radio", key: "r1", label: "Compact", checked: true, onSelect: () => undefined },
  { kind: "radio", key: "r2", label: "Comfortable", checked: false, onSelect: () => undefined },
  { kind: "separator", key: "s2" },
  { key: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => undefined },
];

function Menus() {
  const menu = useContextMenu({ title: "Row", entries: MENU_ENTRIES });
  return (
    <Group id="kit-menus" title="Menus">
      <Case name="Menu, inline">
        <Menu label="Entries">
          <MenuEntries entries={MENU_ENTRIES} onChosen={() => undefined} />
        </Menu>
      </Case>
      <Case name="ToolbarMenu: icon and button">
        <ToolbarMenu label="Actions" icon="more" entries={MENU_ENTRIES} />
        <ToolbarMenu
          label="Create"
          icon="plus"
          text="Create"
          appearance="button"
          entries={MENU_ENTRIES}
        />
      </Case>
      <Case name="ContextMenu: right click the row">
        <List label="Rows with a context menu">
          <Row
            id="kit-context-row"
            interactive
            title="Right click here"
            meta="or long press"
            {...withTrigger({}, menu.trigger)}
          />
        </List>
        <ContextMenu {...menu.props} />
      </Case>
    </Group>
  );
}

const TABS = [
  { key: "query", label: "Query" },
  { key: "display", label: "Display" },
  { key: "alerts", label: "Alerts" },
] as const;

function Navigation() {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("query");
  const [page, setPage] = useState(2);
  return (
    <Group id="kit-navigation" title="Navigation">
      <Case name="Tabs">
        <div className="kit-gallery__fill">
          <Tabs label="Panel" idBase="kit-tabs" tabs={TABS} value={tab} onChange={setTab} />
          <TabPanel idBase="kit-tabs" value={tab}>
            <Hint>The panel of the chosen tab.</Hint>
          </TabPanel>
        </div>
      </Case>
      <Case name="Breadcrumbs">
        <Breadcrumbs
          crumbs={[
            { label: "Dashboards", link: { to: "/" } },
            { label: "Operations", link: { to: "/" } },
            { label: "Checkout" },
          ]}
        />
      </Case>
      <Case name="Pagination: first page">
        <Pagination
          label="Pages 1"
          page={1}
          pageCount={9}
          onPrevious={() => undefined}
          onNext={() => undefined}
        />
      </Case>
      <Case name="Pagination: middle, live">
        <Pagination
          label="Pages 2"
          page={page}
          pageCount={9}
          onPrevious={() => setPage(page - 1)}
          onNext={() => setPage(page + 1)}
        />
      </Case>
      <Case name="Pagination: last page, and without a count">
        <Pagination
          label="Pages 3"
          page={9}
          pageCount={9}
          onPrevious={() => undefined}
          onNext={() => undefined}
        />
        <Pagination
          label="Pages 4"
          page={3}
          hasNext={false}
          onPrevious={() => undefined}
          onNext={() => undefined}
        />
        <Pagination
          label="Pages 5"
          page={2}
          pageCount={9}
          disabled
          onPrevious={() => undefined}
          onNext={() => undefined}
        />
      </Case>
    </Group>
  );
}

function Overlays() {
  const [popover, setPopover] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <Group id="kit-overlays" title="Overlays">
      <Case name="Popover, Drawer, Dialog, ConfirmDialog: open them">
        <Button
          ref={anchor}
          variant="secondary"
          aria-expanded={popover}
          aria-controls="kit-popover"
          onClick={() => setPopover(!popover)}
        >
          Open popover
        </Button>
        <Popover
          id="kit-popover"
          open={popover}
          onClose={() => setPopover(false)}
          anchorRef={anchor}
          title="Popover"
        >
          <Hint>A small box of facts next to its button.</Hint>
        </Popover>
        <Button variant="secondary" onClick={() => setDrawer(true)}>
          Open drawer
        </Button>
        <Button variant="secondary" onClick={() => setDialog(true)}>
          Open dialog
        </Button>
        <Button variant="danger" onClick={() => setConfirm(true)}>
          Open confirmation
        </Button>
      </Case>
      <Case name="Tooltip: hover the icon button">
        <IconButton icon="help" label="Help for this page" />
      </Case>
      <Drawer title="Drawer" open={drawer} onClose={() => setDrawer(false)}>
        <Hint>The drawer holds a form or a list beside the page.</Hint>
        <Field label="Name">
          <Input value="Sales" readOnly />
        </Field>
      </Drawer>
      <Dialog
        title="Dialog"
        open={dialog}
        onClose={() => setDialog(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={() => setDialog(false)}>
              Save
            </Button>
          </>
        }
      >
        <Field label="Name">
          <Input value="Sales" readOnly />
        </Field>
      </Dialog>
      <ConfirmDialog
        title="Delete the dashboard?"
        open={confirm}
        confirmLabel="Delete"
        onConfirm={() => setConfirm(false)}
        onCancel={() => setConfirm(false)}
      >
        This cannot be undone.
      </ConfirmDialog>
    </Group>
  );
}

function Feedback() {
  return (
    <Group id="kit-feedback" title="Feedback and status">
      <Case name="Notice: info, warning, danger, with actions">
        <div className="kit-gallery__fill">
          <Notice tone="info">Your changes are saved.</Notice>
          <Notice tone="warning">The source answers slowly.</Notice>
          <Notice
            tone="danger"
            actions={
              <Button variant="secondary" size="small">
                Retry
              </Button>
            }
          >
            The query failed.
          </Notice>
        </div>
      </Case>
      <Case name="Badge and Tag">
        <Badge>Neutral</Badge>
        <Badge tone="quiet">Quiet</Badge>
        <Badge tone="outlined" icon="plus">
          Outlined
        </Badge>
        <BadgeList label="Roles">
          <BadgeItem>Admin</BadgeItem>
          <BadgeItem tone="quiet">Editor</BadgeItem>
        </BadgeList>
        <Tag>env=prod</Tag>
        <Tag mono>host-01</Tag>
        <Tag onRemove={() => undefined} removeLabel="Remove tag team=ops">
          team=ops
        </Tag>
      </Case>
      <Case name="Progress: value, empty, full, unknown">
        <div className="kit-gallery__fill">
          <Progress label="Half" value={50} />
          <Progress label="Empty" value={0} />
          <Progress label="Full" value={100} />
          <Progress label="Unknown" />
        </div>
      </Case>
      <Case name="Skeleton: lines and panel">
        <div className="kit-gallery__fill">
          <Skeleton lines={3} />
          <Skeleton variant="panel" />
        </div>
      </Case>
      <Case name="Toast: show one">
        <Button
          variant="secondary"
          onClick={() => showToast({ message: "Dashboard saved", undo: () => undefined })}
        >
          Show a toast
        </Button>
        <Button
          variant="secondary"
          onClick={() => showErrorToast("The dashboard could not be saved.")}
        >
          Show an error
        </Button>
      </Case>
      <Case name="EmptyState">
        <EmptyState
          icon="dashboards"
          title="No dashboards yet"
          action={{
            label: "New dashboard",
            icon: "plus",
            look: "primary",
            onClick: () => undefined,
          }}
        >
          Dashboards collect panels that show your data.
        </EmptyState>
      </Case>
    </Group>
  );
}

const ROWS = [
  { name: "Checkout", kind: "Dashboard", count: 14 },
  { name: "Latency", kind: "Panel", count: 9 },
  { name: "Orders", kind: "Dashboard", count: 31 },
];

function nextSort(sort: TableSort): TableSort {
  return sort === "ascending" ? "descending" : "ascending";
}

function Data() {
  const [sort, setSort] = useState<TableSort>("none");
  const rows = sort === "descending" ? [...ROWS].reverse() : ROWS;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  return (
    <Group id="kit-data" title="Data and lists">
      <Case name="Table: sortable, stacks on a phone">
        <div className="kit-gallery__fill">
          <Table stack>
            <TableHead>
              <TableRow>
                <TableHeader sort={sort} onSort={() => setSort(nextSort(sort))}>
                  Name
                </TableHeader>
                <TableHeader>Kind</TableHeader>
                <TableHeader>Panels</TableHeader>
                <TableHeader actions>
                  <span className="visually-hidden">Actions</span>
                </TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.name}>
                  <TableCell>{row.name}</TableCell>
                  <TableCell label="Kind" muted>
                    {row.kind}
                  </TableCell>
                  <TableCell label="Panels">{row.count}</TableCell>
                  <TableCell actions>
                    <IconButton icon="more" label={`More for ${row.name}`} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Case>
      <Case name="Table, compact">
        <div className="kit-gallery__fill">
          <Table compact>
            <TableHead>
              <TableRow>
                <TableHeader sort="ascending" onSort={() => undefined}>
                  Name
                </TableHeader>
                <TableHeader>Kind</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                <TableCell>Checkout</TableCell>
                <TableCell muted>Dashboard</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Latency</TableCell>
                <TableCell muted>Panel</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </div>
      </Case>
      <Case name="List and Row: compact, comfortable, interactive, found">
        <div className="kit-gallery__fill">
          <List label="Rows">
            <Row title="Compact row" meta="Dashboard" />
            <Row title="Interactive row" meta="hover me" interactive />
            <Row title="Found row" meta="matches" found />
            <Row
              density="comfortable"
              leading={<Icon name="dashboards" />}
              title="Comfortable row"
              detail="A second line with more about the row."
              actions={<IconButton icon="more" label="More" />}
            />
          </List>
        </div>
      </Case>
      <Case name="ListToolbar">
        <div className="kit-gallery__fill">
          <ListToolbar label="Filters">
            <ListSearch label="Search by name" value={query} onChange={setQuery} />
            <LabelledSelect label="Kind" value={kind} onChange={setKind}>
              <option value="all">All</option>
              <option value="dash">Dashboards</option>
            </LabelledSelect>
            <ListToolbarEnd>
              <Button variant="primary" icon="plus">
                New
              </Button>
            </ListToolbarEnd>
          </ListToolbar>
        </div>
      </Case>
      <Case name="Card and CardGrid">
        <CardGrid>
          <Card
            title="Padded card"
            padded
            headerEnd={
              <Button variant="ghost" size="small">
                Edit
              </Button>
            }
          >
            <Hint>Content of the card.</Hint>
          </Card>
          <Card title="With a body">
            <CardBody>
              <Hint>Content in the card body.</Hint>
            </CardBody>
          </Card>
        </CardGrid>
      </Case>
      <Case name="FigureTiles">
        <FigureTiles label="Totals">
          <FigureTile label="Dashboards" value={42} note="3 new this week" />
          <FigureTile label="Last run" value="18 Jun 2025" small />
          <FigureTile label="Data sources" value={7} />
        </FigureTiles>
      </Case>
    </Group>
  );
}

function Misc() {
  return (
    <Group id="kit-misc" title="Details">
      <Case name="Avatar: sizes, alone">
        <Avatar name="Maurice Kleindienst" size="small" />
        <Avatar name="Maurice Kleindienst" />
        <Avatar name="Maurice Kleindienst" size="large" alone />
        <Avatar name="Ops" />
      </Case>
      <Case name="Kbd">
        <Kbd>Ctrl</Kbd>
        <Kbd>K</Kbd>
        <Kbd>Esc</Kbd>
      </Case>
      <Case name="Disclosure: closed and open">
        <div className="kit-gallery__fill">
          <Disclosure summary="Closed">
            <Hint>Hidden until opened.</Hint>
          </Disclosure>
          <Disclosure summary="Open" defaultOpen>
            <Hint>Shown from the start.</Hint>
          </Disclosure>
        </div>
      </Case>
      <Case name="QueryPreview">
        <div className="kit-gallery__fill">
          <QueryPreview
            label="Query"
            query={{ sql: "SELECT region, count(*) FROM orders GROUP BY region" }}
          />
        </div>
      </Case>
      <Case name="CutText and Icon">
        <div className="kit-gallery__narrow">
          <CutText text="A long name that does not fit and is cut with an ellipsis at the end of the line" />
        </div>
        <Icon name="dashboards" />
        <Icon name="explore" />
        <Icon name="alert" />
        <Icon name="settings" />
      </Case>
    </Group>
  );
}

export function Gallery() {
  return (
    <main className="kit-gallery">
      <h1 className="kit-gallery__heading">Kit gallery</h1>
      <Buttons />
      <Fields />
      <Choices />
      <Menus />
      <Navigation />
      <Overlays />
      <Feedback />
      <Data />
      <Misc />
    </main>
  );
}
