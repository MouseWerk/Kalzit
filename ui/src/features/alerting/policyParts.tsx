import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Icon } from "../../components/Icon";
import { Select } from "../../components/Select";
import { type Translate, useI18n } from "../../i18n/i18n";
import { errorReason } from "../datasources/reasons";
import type { ContactKind, ContactPoint, Rule } from "./api";
import { checkRoutes, policyKeys } from "./policies";
import {
  blockedBy,
  EACH_INSTANCE,
  effectiveContactPoints,
  effectiveValue,
  findNode,
  type Policy,
  type PolicyMatcher,
  type PolicyNode,
  pathOf,
  policyMatches,
  shortDuration,
  walk,
} from "./policyModel";
import { alertingErrorText } from "./reasons";
import { labelPairs } from "./ruleModel";
import { Segmented } from "./shared";

/**
 * Pieces the policy pages, the rule editor and the rules list share: a contact point as a chip,
 * a way as "Standard › Lager › Lager kritisch", the times with inherited ones as a word, and the
 * route checker ("Weg prüfen").
 */

const KIND_LETTER: Record<ContactKind, string> = {
  mail: "M",
  webhook: "W",
  slack: "S",
  teams: "T",
  jira: "J",
};

/** A contact point with its kind as a letter; never recipients or URLs. */
export function ContactChip({ point }: { point: ContactPoint | undefined }) {
  const { t } = useI18n();
  if (point === undefined) {
    return <span className="alert-chip">{t("alerting.policies.unknownContact")}</span>;
  }
  return (
    <span className="alert-chip" title={t(`alerting.contact.kind.${point.kind}`)}>
      <span className="alert-kind" aria-hidden="true">
        {KIND_LETTER[point.kind]}
      </span>
      {point.name}
      <span className="visually-hidden">({t(`alerting.contact.kind.${point.kind}`)})</span>
    </span>
  );
}

export function ContactChips({
  ids,
  points,
}: {
  ids: readonly string[];
  points: readonly ContactPoint[];
}) {
  return (
    <span className="alert-labels">
      {ids.map((id) => (
        <ContactChip key={id} point={points.find((point) => point.id === id)} />
      ))}
    </span>
  );
}

export function matcherText(matcher: PolicyMatcher): string {
  return `${matcher.label} ${matcher.op} ${matcher.value}`;
}

export function MatcherChips({ matchers }: { matchers: readonly PolicyMatcher[] }) {
  return (
    <span className="alert-labels">
      {matchers.map((matcher) => (
        <span key={matcherText(matcher)} className="alert-chip alert-chip--mono" translate="no">
          {matcherText(matcher)}
        </span>
      ))}
    </span>
  );
}

/** "Standard › Lager › Lager kritisch". */
export function wayText(node: PolicyNode): string {
  return pathOf(node)
    .map((policy) => policy.name)
    .join(" › ");
}

export function WayText({ node }: { node: PolicyNode }) {
  const path = pathOf(node);
  return (
    <span className="alert-way">
      {path.map((policy, index) => (
        <span key={policy.id}>
          {index === 0 ? null : (
            <span className="alert-way__sep" aria-hidden="true">
              {" › "}
            </span>
          )}
          {index === 0 ? null : <span className="visually-hidden">, </span>}
          <span>{policy.name}</span>
        </span>
      ))}
    </span>
  );
}

/** A duration in the tree's short form; 0 for the repeat is "aus". */
export function timeText(t: Translate, secs: number, repeat = false): string {
  return repeat && secs === 0 ? t("alerting.policies.off") : shortDuration(secs);
}

export function groupByText(t: Translate, groupBy: readonly string[]): string {
  if (groupBy.length === 0) return t("alerting.policies.group.all");
  if (groupBy.length === 1 && groupBy[0] === EACH_INSTANCE)
    return t("alerting.policies.group.each");
  return groupBy.join(", ");
}

/** The three times of a node as they apply: "30 s · 5 min · 4 h". */
export function effectiveTimesText(t: Translate, node: PolicyNode): string {
  return [
    timeText(t, effectiveValue(node, "groupWaitSecs").value),
    timeText(t, effectiveValue(node, "groupIntervalSecs").value),
    timeText(t, effectiveValue(node, "repeatIntervalSecs").value, true),
  ].join(" · ");
}

/**
 * What a policy sets itself of grouping and the three times, as the tree's last column says it.
 * All four: the bare values in the column's order ("alertname", "30 s", "5 min", "4 h"). Only
 * some: each time with its name, since its place no longer tells which one it is ("Wiederholen
 * 12 h"), and `inherits` for the rest. None: no parts, `inherits` alone. `named` holds the same
 * parts with every time named, for where the column's heading is not shown (a phone); `grouping`
 * says whether the first part is the grouping.
 */
export function ownSettings(
  t: Translate,
  policy: Pick<Policy, "groupBy" | "groupWaitSecs" | "groupIntervalSecs" | "repeatIntervalSecs">,
): { parts: string[]; named: string[]; inherits: boolean; grouping: boolean } {
  const times = [
    { value: policy.groupWaitSecs, named: "alerting.policies.own.wait", repeat: false },
    { value: policy.groupIntervalSecs, named: "alerting.policies.own.interval", repeat: false },
    { value: policy.repeatIntervalSecs, named: "alerting.policies.own.repeat", repeat: true },
  ] as const;
  const inherits = policy.groupBy === null || times.some((time) => time.value === null);
  const grouping = policy.groupBy !== null;
  const parts = policy.groupBy === null ? [] : [groupByText(t, policy.groupBy)];
  const named = [...parts];
  for (const time of times) {
    if (time.value !== null) {
      const value = timeText(t, time.value, time.repeat);
      named.push(t(time.named, { value }));
      parts.push(inherits ? t(time.named, { value }) : value);
    }
  }
  return { parts, named, inherits, grouping };
}

/**
 * The tree's last column on one line: own values, and the word "geerbt" once for all the policy
 * leaves to the one above. A part never breaks inside; the dot stays at the end of its part, so
 * a line that wraps never starts with one. A time that stands bare under the column's heading
 * is there a second time with its name; the style sheet shows that one where the heading is
 * hidden (the narrow tree), so a phone never reads bare numbers.
 */
export function OwnSettings({ policy }: { policy: Policy }) {
  const { t } = useI18n();
  const { parts, named, inherits, grouping } = ownSettings(t, policy);
  const last = parts.length - 1;
  return (
    <span className="alert-times">
      {parts.map((part, index) => (
        <span
          // Each part is another setting, so its named form is its own.
          key={named[index] ?? part}
          className="alert-times__part"
          // Label names are data: a translating browser leaves the grouping alone.
          translate={grouping && index === 0 ? "no" : undefined}
        >
          {part === named[index] ? (
            part
          ) : (
            <>
              <span className="alert-times__bare">{part}</span>
              <span className="alert-times__named">{named[index]}</span>
            </>
          )}
          {index < last || inherits ? " · " : null}
        </span>
      ))}
      {inherits ? (
        <span className="alert-times__part alert-inherited">
          {t(parts.length === 0 ? "alerting.policies.inherited" : "alerting.policies.own.rest")}
        </span>
      ) : null}
    </span>
  );
}

/** What a way delivers: contact points, group, times, escalation. */
export function WayFacts({ node, points }: { node: PolicyNode; points: readonly ContactPoint[] }) {
  const { t } = useI18n();
  const contacts = effectiveContactPoints(node).value;
  const steps = node.policy.escalations;
  return (
    <dl className="alert-facts">
      <dt>{t("alerting.policies.column.contactPoints")}</dt>
      <dd>
        {contacts.length === 0 ? (
          <span className="alert-warn-text">{t("alerting.policies.notDelivered")}</span>
        ) : (
          <ContactChips ids={contacts} points={points} />
        )}
      </dd>
      <dt>{t("alerting.policies.facts.group")}</dt>
      <dd>{groupByText(t, effectiveValue(node, "groupBy").value)}</dd>
      <dt>{t("alerting.policies.facts.times")}</dt>
      <dd>{effectiveTimesText(t, node)}</dd>
      {steps.length === 0 ? null : (
        <>
          <dt>{t("alerting.policies.facts.escalation")}</dt>
          <dd>
            {steps
              .map((step) =>
                t("alerting.policies.facts.step", {
                  after: shortDuration(step.waitSecs),
                  names: step.contactPointIds
                    .map((id) => points.find((point) => point.id === id)?.name ?? "–")
                    .join(", "),
                }),
              )
              .join(" · ")}
          </dd>
        </>
      )}
    </dl>
  );
}

/** The value after it stayed the same for `ms`; compared by content, so a new object is fine. */
export function useDebounced<T>(value: T, ms: number): T {
  const key = JSON.stringify(value);
  const [shown, setShown] = useState({ key, value });
  useEffect(() => {
    if (key === shown.key) return;
    const timer = setTimeout(() => setShown({ key, value }), ms);
    return () => clearTimeout(timer);
  }, [key, value, ms, shown.key]);
  return shown.value;
}

export function parseLabelText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(/[\n,]+/)) {
    const at = part.indexOf("=");
    if (at <= 0) continue;
    const key = part.slice(0, at).trim();
    if (key !== "") out[key] = part.slice(at + 1).trim();
  }
  return out;
}

/** An instance's labels as the tree sees them: the rule's, the instance's and the rule name. */
export function routingLabels(
  rule: Pick<Rule, "name" | "labels">,
  instance: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return { ...rule.labels, ...instance, alertname: rule.name };
}

/** Why a policy whose own conditions hold is not reached: an earlier sibling stops the search. */
function blockedNotes(
  root: PolicyNode,
  routes: readonly PolicyNode[],
  labels: Readonly<Record<string, string>>,
): { policy: Policy; by: Policy }[] {
  const onWay = new Set<string>();
  for (const end of routes) for (const policy of pathOf(end)) onWay.add(policy.id);
  const out: { policy: Policy; by: Policy }[] = [];
  for (const node of walk(root)) {
    if (node.parent === null || onWay.has(node.policy.id) || !onWay.has(node.parent.policy.id)) {
      continue;
    }
    // Regular expressions are the server's to judge; a note never guesses about them.
    if (!exactOnly(node.policy) || !policyMatches(node.policy, labels)) continue;
    const by = blockedBy(node, labels);
    if (by !== null && exactOnly(by)) out.push({ policy: node.policy, by });
  }
  return out;
}

/** Whether a policy's conditions are only = and != (no regular expression). */
function exactOnly(policy: Policy): boolean {
  return policy.matchers.every((matcher) => matcher.op === "=" || matcher.op === "!=");
}

/** The ways of one set of labels as the server's route check answered them, as cards. */
export function Ways({
  root,
  labels,
  points,
  ends,
  explain = true,
}: {
  root: PolicyNode;
  labels: Readonly<Record<string, string>>;
  points: readonly ContactPoint[];
  /** The policies the ways end at, in the server's order. */
  ends: readonly string[];
  /** Whether to say why a matching policy is not reached (not for hidden labels). */
  explain?: boolean;
}) {
  const { t } = useI18n();
  const routes = ends.flatMap((id) => {
    const node = findNode(root, id);
    return node === undefined ? [] : [node];
  });
  const notes = explain ? blockedNotes(root, routes, labels) : [];
  return (
    <div className="alert-ways">
      <p className="alert-overline">
        {t("alerting.policies.check.ways", { count: routes.length })}
      </p>
      {routes.map((node) => (
        <section key={node.policy.id} className="alert-way-card">
          <p className="alert-way-card__head">
            <WayText node={node} />
            {node.policy.continue ? (
              <span className="alert-chip">{t("alerting.policies.continue")}</span>
            ) : null}
          </p>
          <WayFacts node={node} points={points} />
        </section>
      ))}
      {notes.map((note) => (
        <p key={note.policy.id} className="alert-hint">
          {t("alerting.policies.check.blocked", { name: note.policy.name, by: note.by.name })}
        </p>
      ))}
    </div>
  );
}

/**
 * "Weg prüfen" (board frame 1): labels typed in, or a rule with its instances, and the ways they
 * take with contact points and times. Everyone who sees the tree may use it.
 */
export function RouteChecker({
  orgId,
  root,
  points,
  rules,
  id,
}: {
  orgId: string;
  root: PolicyNode;
  points: readonly ContactPoint[];
  rules: readonly Rule[];
  id?: string;
}) {
  const { t } = useI18n();
  const ids = useId();
  const [mode, setMode] = useState<"labels" | "rule">("labels");
  const [text, setText] = useState("");
  const [ruleId, setRuleId] = useState("");
  const chosen = rules.find((rule) => rule.id === ruleId);
  // A stored rule's instances are checked on the server, which has their labels.
  const checked = useQuery({
    queryKey: [...policyKeys.list(orgId), "route", ruleId],
    queryFn: ({ signal }) => checkRoutes(orgId, { ruleId }, signal),
    enabled: chosen !== undefined,
  });
  // Typed labels go to the server's route check too, once typing pauses: one judge of the ways.
  const labels = useDebounced(parseLabelText(text), 300);
  const typed = Object.keys(labels).length > 0;
  const fromLabels = useQuery({
    queryKey: [...policyKeys.list(orgId), "route-typed", JSON.stringify(labels)],
    queryFn: ({ signal }) => checkRoutes(orgId, { labels: [labels] }, signal),
    enabled: mode === "labels" && typed,
    staleTime: 10_000,
  });
  const typedWays = fromLabels.data?.items[0];
  const labelsError =
    fromLabels.isError && errorReason(fromLabels.error) !== undefined
      ? alertingErrorText(t, fromLabels.error)
      : null;
  return (
    <section
      className="alert-card alert-pad alert-checker"
      aria-labelledby={`${ids}-title`}
      id={id}
      tabIndex={-1}
    >
      <header className="alert-preview__head">
        <h2 className="alert-step__title" id={`${ids}-title`}>
          {t("alerting.policies.check.title")}
        </h2>
        <Segmented
          label={t("alerting.policies.check.mode")}
          value={mode}
          options={[
            { value: "labels", label: t("alerting.policies.check.labels") },
            { value: "rule", label: t("alerting.policies.check.rule") },
          ]}
          onChange={(value) => setMode(value === "rule" ? "rule" : "labels")}
        />
      </header>
      <div className="alert-checker__body">
        <div className="alert-checker__input">
          {mode === "labels" ? (
            <div className="field">
              <label className="field__label" htmlFor={`${ids}-labels`}>
                {t("alerting.policies.check.labels")}
              </label>
              <textarea
                id={`${ids}-labels`}
                className="input input--mono alert-textarea"
                rows={5}
                spellCheck={false}
                value={text}
                placeholder={t("alerting.policies.check.placeholder")}
                aria-invalid={labelsError === null ? undefined : true}
                aria-describedby={
                  labelsError === null
                    ? `${ids}-labels-hint`
                    : `${ids}-labels-error ${ids}-labels-hint`
                }
                onChange={(event) => setText(event.target.value)}
              />
              {labelsError === null ? null : (
                <p className="field__error" id={`${ids}-labels-error`} role="alert">
                  <Icon name="alert" />
                  <span>{labelsError}</span>
                </p>
              )}
              <p className="field__hint" id={`${ids}-labels-hint`}>
                {t("alerting.policies.check.labelsHint")}
              </p>
            </div>
          ) : (
            <div className="field">
              <label className="field__label" htmlFor={`${ids}-rule`}>
                {t("alerting.policies.check.rule")}
              </label>
              <Select id={`${ids}-rule`} value={ruleId} onChange={(value) => setRuleId(value)}>
                <option value="">{t("alerting.policies.check.pickRule")}</option>
                {rules.map((rule) => (
                  <option key={rule.id} value={rule.id}>
                    {rule.name}
                  </option>
                ))}
              </Select>
              <p className="field__hint">{t("alerting.policies.check.ruleHint")}</p>
            </div>
          )}
        </div>
        <div className="alert-checker__result" aria-live="polite">
          {mode === "labels" ? (
            !typed ? (
              <p className="alert-hint">{t("alerting.policies.check.empty")}</p>
            ) : fromLabels.isError ? (
              labelsError === null ? (
                <p className="field__error">{alertingErrorText(t, fromLabels.error)}</p>
              ) : null
            ) : typedWays === undefined ? null : (
              // One label set was sent, so there is one answer.
              <Ways
                root={root}
                labels={typedWays.labels}
                points={points}
                ends={typedWays.routes.map((route) => route.policyId)}
              />
            )
          ) : chosen === undefined ? (
            <p className="alert-hint">{t("alerting.policies.check.emptyRule")}</p>
          ) : checked.isError ? (
            <p className="field__error">{alertingErrorText(t, checked.error)}</p>
          ) : (
            <>
              {chosen.routing === "direct" ? (
                <p className="alert-note">{t("alerting.policies.check.direct")}</p>
              ) : null}
              {(checked.data?.items ?? []).some((item) => item.dataHidden) ? (
                <p className="alert-note">{t("alerting.policies.check.hidden")}</p>
              ) : null}
              {(checked.data?.items ?? []).map((item, index) => (
                <div
                  key={item.fingerprint ?? `${index}:${labelPairs(item.labels).join(",")}`}
                  className="alert-checker__instance"
                >
                  <p className="alert-mono-cell">{labelPairs(item.labels).join(", ")}</p>
                  <Ways
                    root={root}
                    labels={item.labels}
                    points={points}
                    ends={item.routes.map((route) => route.policyId)}
                    explain={!item.dataHidden}
                  />
                </div>
              ))}
              {checked.data?.truncated === true ? (
                <p className="alert-hint">{t("alerting.routing.truncated")}</p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
