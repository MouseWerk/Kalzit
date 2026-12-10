import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { isApiError } from "../../api/client";
import type { CertificateOffer } from "../../api/generated/shapes";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ContextMenu, useRowContextMenu } from "../../components/ContextMenu";
import { Icon } from "../../components/Icon";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { Notice } from "../../components/Notice";
import { PageActions } from "../../components/Page";
import { Select } from "../../components/Select";
import { STACK_ROLES } from "../../components/stackTable";
import { ToolbarMenu, type ToolbarMenuEntry } from "../../components/ToolbarMenu";
import { loadArea, useI18n } from "../../i18n/i18n";
import { writeClipboard } from "../../lib/clipboard";
import { showToast } from "../../lib/toasts";
import { useCurrentOrg } from "../../org/useOrg";
import { ConfirmDialog, Dialog } from "../admin/components/Dialog";
import { errorReason } from "../datasources/reasons";
import { TrustCertificateDialog, TrustedCertificateRow } from "../datasources/TrustCertificate";
import {
  ALERTING_KEY,
  CONTACT_KINDS,
  type ContactKind,
  type ContactPoint,
  type ContactPointInput,
  contactPointsQuery,
  createContactPoint,
  deleteContactPoint,
  type JiraContactSettings,
  rotateSecret,
  type TestResult,
  testContactPoint,
  updateContactPoint,
} from "./api";
import { ContactNetworkField } from "./ContactNetworkField";
import { GroupedMessage, sampleGroup } from "./GroupedMessage";
import type { JiraContactFormProps } from "./JiraContactForm";
import { cleanJiraSettings, newJiraSettings } from "./jiraSettings";
import { chatUrlText, contactSummary } from "./RuleEditorPage";
import { alertingErrorText, deliveryResultText } from "./reasons";
import { AlertingLayout, Segmented, useAlerting, useAlertTime } from "./shared";

// The Jira part of the form loads with the Jira texts (area jira).
const JIRA_FORM = pieceSource<JiraContactFormProps>(() =>
  loadArea("jira")
    .then(() => import("./JiraContactForm"))
    .then((module) => ({ default: module.JiraContactForm })),
);

const MAX_RECIPIENTS = 20;

/** The editor of one contact point: a new one of either kind, or an existing one. */
type Editing = { point: ContactPoint | null };

/**
 * "Alerting > Kontaktpunkte" (board frames 8A and 8B): where notifications go. Organization
 * admins (`alerts:contacts`) add, change, test and delete them and renew a webhook's secret;
 * everyone else sees the list read-only with recipients as a count and webhooks by host.
 */
export function ContactPointsPage() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const { orgId, canContacts, status } = useAlerting();
  const points = useQuery({ ...contactPointsQuery(orgId), enabled: orgId !== "" });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<ContactPoint | null>(null);
  const [secret, setSecret] = useState<{ name: string; secret: string } | null>(null);
  // A Jira test opens a real issue: it asks first (D19).
  const [confirmTest, setConfirmTest] = useState<ContactPoint | null>(null);
  const time = useAlertTime();

  const remove = useMutation({
    mutationFn: (point: ContactPoint) => deleteContactPoint(orgId, point.id),
    onSuccess: async (_, point) => {
      setDeleting(null);
      showToast({ message: t("alerting.contact.deleted", { name: point.name }) });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId] });
    },
  });
  // A secret lives only while its dialog shows: the answers that carried it are not kept.
  const rotate = useMutation({
    gcTime: 0,
    mutationFn: (point: ContactPoint) => rotateSecret(orgId, point.id),
    onSuccess: async (answer, point) => {
      setSecret({ name: point.name, secret: answer.secret });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId, "contact-points"] });
    },
    onError: (error) => showToast({ message: alertingErrorText(t, error), error: true }),
  });
  // A test that failed on the receiver's certificate offers to trust it (D12).
  const [trusting, setTrusting] = useState<{
    point: ContactPoint;
    offer: CertificateOffer;
  } | null>(null);
  const test = useMutation({
    mutationFn: (point: ContactPoint) => testContactPoint(orgId, point.id),
    onSuccess: (result, point) => {
      const offer = trustOffer(result, point.tlsSkipVerify === true, point.tlsPinSha256);
      showToast({
        message: testText(t, result, point.name),
        ...(result.ok ? {} : { error: true }),
        ...(offer === null
          ? {}
          : {
              action: {
                label: t("datasources.tlsTrust.offer"),
                run: () => setTrusting({ point, offer }),
              },
            }),
      });
    },
    onError: (error) => showToast({ message: testErrorText(t, error), error: true }),
  });
  const trust = useMutation({
    mutationFn: ({ point, offer }: { point: ContactPoint; offer: CertificateOffer }) =>
      updateContactPoint(orgId, point.id, trustInput(point, offer.sha256)),
    onSuccess: async (saved) => {
      setTrusting(null);
      showToast({ message: t("alerting.contact.trustSaved", { name: saved.name }) });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId] });
    },
  });

  const list = points.data ?? [];
  /** A contact point's "…", and the same on a right click in its row (board ContextMenus086). */
  const entriesOf = (point: (typeof list)[number]): ToolbarMenuEntry[] => [
    {
      key: "edit",
      label: t("alerting.contact.menu.edit"),
      icon: "edit",
      onSelect: () => setEditing({ point }),
    },
    {
      key: "test",
      label: t("alerting.contact.test"),
      icon: "upload",
      onSelect: () => (point.kind === "jira" ? setConfirmTest(point) : test.mutate(point)),
    },
    ...(point.kind === "webhook"
      ? [
          {
            key: "rotate",
            label: t("alerting.contact.rotate"),
            icon: "refresh" as const,
            onSelect: () => rotate.mutate(point),
          },
        ]
      : []),
    { kind: "separator", key: "sep" },
    {
      key: "delete",
      label: t("alerting.contact.menu.delete"),
      icon: "trash",
      danger: true,
      onSelect: () => setDeleting(point),
    },
  ];
  const rowMenu = useRowContextMenu((id) => {
    const point = list.find((each) => each.id === id);
    return point === undefined || !canContacts
      ? null
      : { title: point.name, entries: entriesOf(point) };
  });
  const failed = list.filter((point) => point.lastDelivery !== null && !point.lastDelivery.ok);

  return (
    <AlertingLayout
      tab="contactPoints"
      lead={t(canContacts ? "alerting.contact.leadAdmin" : "alerting.contact.lead")}
      actions={
        canContacts ? (
          <PageActions>
            <button
              type="button"
              className="button button--primary"
              onClick={() => setEditing({ point: null })}
            >
              <Icon name="plus" />
              {t("alerting.contact.add")}
            </button>
          </PageActions>
        ) : null
      }
    >
      {canContacts ? null : (
        <p className="alert-note">
          <Icon name="lock" />
          <span>{t("alerting.contact.readOnly")}</span>
        </p>
      )}
      {points.isError ? <p className="field__error">{alertingErrorText(t, points.error)}</p> : null}
      {failed.map((point) => (
        <p key={point.id} className="alert-alarm" role="status">
          <span>
            <strong>{point.name}</strong>:{" "}
            {t("alerting.contact.failed", {
              error: deliveryResultText(t, point.lastDelivery?.error ?? "failed"),
              rules: point.rules,
            })}{" "}
            <Link to="/alerting/history" search={{ kind: "delivery" }}>
              {t("alerting.contact.toHistory")}
            </Link>
          </span>
        </p>
      ))}
      {points.isSuccess && list.length === 0 ? (
        <p className="alert-card alert-pad alert-muted">{t("alerting.contact.empty")}</p>
      ) : null}
      {list.length === 0 ? null : (
        <div className="alert-card alert-table-wrap">
          <ContextMenu {...rowMenu.props} />
          <table
            className="alert-table alert-table--stack"
            {...STACK_ROLES.table}
            {...rowMenu.trigger}
          >
            <thead {...STACK_ROLES.rowgroup}>
              <tr {...STACK_ROLES.row}>
                <th scope="col" {...STACK_ROLES.columnheader}>
                  {t("alerting.contact.column.name")}
                </th>
                <th scope="col" {...STACK_ROLES.columnheader}>
                  {t("alerting.contact.column.kind")}
                </th>
                {canContacts ? (
                  <th scope="col" {...STACK_ROLES.columnheader}>
                    {t("alerting.contact.column.delivery")}
                  </th>
                ) : null}
                <th scope="col" className="alert-num" {...STACK_ROLES.columnheader}>
                  {t("alerting.contact.column.rules")}
                </th>
                {canContacts ? (
                  <th scope="col" {...STACK_ROLES.columnheader}>
                    <span className="visually-hidden">{t("alerting.rules.column.actions")}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody {...STACK_ROLES.rowgroup}>
              {list.map((point) => {
                const entries = entriesOf(point);
                return (
                  <tr key={point.id} {...STACK_ROLES.row} {...rowMenu.row(point.id)}>
                    <td className="alert-table__lead alert-contact__name" {...STACK_ROLES.cell}>
                      <span className="alert-rule-name">{point.name}</span>
                      <span className="alert-sub">{contactSummary(t, point)}</span>
                    </td>
                    <td {...STACK_ROLES.cell} data-label={t("alerting.contact.column.kind")}>
                      <span className="alert-chip">{t(`alerting.contact.kind.${point.kind}`)}</span>
                      {point.tlsSkipVerify === true ? (
                        <span
                          className="alert-chip"
                          title={t("alerting.contact.tlsSkipBadgeTitle")}
                        >
                          {t("alerting.contact.tlsSkipBadge")}
                        </span>
                      ) : null}
                    </td>
                    {/* The last delivery is answered with `alerts:contacts` only. */}
                    {canContacts ? (
                      <td {...STACK_ROLES.cell} data-label={t("alerting.contact.column.delivery")}>
                        {point.lastDelivery === null ? (
                          <span className="alert-muted">{t("alerting.contact.never")}</span>
                        ) : point.lastDelivery.ok ? (
                          t("alerting.contact.delivered", { at: time(point.lastDelivery.at) })
                        ) : (
                          <span className="alert-warn-text">
                            {t("alerting.contact.deliveryFailed", {
                              at: time(point.lastDelivery.at),
                              error: deliveryResultText(t, point.lastDelivery.error ?? "failed"),
                            })}
                          </span>
                        )}
                      </td>
                    ) : null}
                    <td
                      className="alert-num"
                      {...STACK_ROLES.cell}
                      data-label={t("alerting.contact.column.rules")}
                    >
                      {point.rules}
                    </td>
                    {canContacts ? (
                      <td
                        className="alert-table__tool alert-table__tool--end"
                        {...STACK_ROLES.cell}
                      >
                        <ToolbarMenu
                          label={t("alerting.contact.menu.label", { name: point.name })}
                          icon="more"
                          entries={entries}
                        />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="alert-hint">
        {t(canContacts ? "alerting.contact.footerAdmin" : "alerting.contact.footer")}
      </p>
      {editing === null ? null : (
        <ContactPointDialog
          key={editing.point?.id ?? "new"}
          orgId={orgId}
          point={editing.point}
          mailConfigured={status?.mailConfigured ?? true}
          onClose={() => setEditing(null)}
          onCreated={(name, value) => {
            setEditing(null);
            if (value !== null) setSecret({ name, secret: value });
          }}
          onRotate={(point) => rotate.mutate(point)}
        />
      )}
      <ConfirmDialog
        open={confirmTest !== null}
        title={t("alerting.jira.testTitle", { name: confirmTest?.name ?? "" })}
        confirmLabel={t("alerting.jira.testConfirm")}
        busy={test.isPending}
        onConfirm={() => {
          if (confirmTest !== null) test.mutate(confirmTest);
          setConfirmTest(null);
        }}
        onClose={() => setConfirmTest(null)}
      >
        {t("alerting.jira.testText")}
      </ConfirmDialog>
      <SecretDialog
        value={secret}
        onClose={() => {
          setSecret(null);
          rotate.reset();
        }}
      />
      {trusting === null ? null : (
        <TrustCertificateDialog
          offer={trusting.offer}
          busy={trust.isPending}
          error={trust.isError ? alertingErrorText(t, trust.error) : null}
          onConfirm={() => trust.mutate(trusting)}
          onClose={() => {
            setTrusting(null);
            trust.reset();
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={t("alerting.contact.deleteTitle", { name: deleting?.name ?? "" })}
        confirmLabel={t("alerting.contact.menu.delete")}
        busy={remove.isPending}
        error={remove.isError ? deleteErrorText(t, remove.error) : null}
        onConfirm={() => deleting !== null && remove.mutate(deleting)}
        onClose={() => {
          setDeleting(null);
          remove.reset();
        }}
      >
        {t("alerting.contact.deleteText")}
      </ConfirmDialog>
    </AlertingLayout>
  );
}

function testText(t: ReturnType<typeof useI18n>["t"], result: TestResult, name: string): string {
  if (result.result === "429" && result.retryAfterSecs !== null) {
    return t("alerting.contact.testThrottled", { name, secs: result.retryAfterSecs });
  }
  if (result.ok && result.issueKey !== null) {
    return t("alerting.jira.testOk", { key: result.issueKey });
  }
  if (result.ok) {
    return result.durationMs === null
      ? t("alerting.contact.testSent", { name })
      : t("alerting.contact.testOk", { name, ms: result.durationMs });
  }
  return t("alerting.contact.testFailed", { name, error: deliveryResultText(t, result.result) });
}

/**
 * The certificate a failed test offers to trust, unless the certificate check is off (it wins
 * over a trusted certificate) or exactly that one is trusted already.
 */
function trustOffer(
  result: TestResult,
  skipVerify: boolean,
  pinned: string | undefined,
): CertificateOffer | null {
  if (result.ok || result.certificate === null || skipVerify) return null;
  return result.certificate.sha256 === pinned ? null : result.certificate;
}

/**
 * The stored contact point again with another trusted certificate: what "Vertrauen" saves.
 * Slack and Teams keep their URL; Jira keeps its token (the address does not change).
 */
function trustInput(point: ContactPoint, pin: string | null, version = point.version) {
  const input: ContactPointInput = {
    name: point.name,
    kind: point.kind,
    language: point.language,
    tlsSkipVerify: point.tlsSkipVerify === true,
    networkProfile: point.networkProfile ?? "",
    tlsPinSha256: pin,
    version,
  };
  if (point.kind === "webhook" && point.url !== undefined) input.url = point.url;
  if (point.kind === "jira" && point.jira !== undefined) input.jira = point.jira;
  return input;
}

/** A contact point in use: by rules, and since 0.7.2 by policies, which are named. */
function deleteErrorText(t: ReturnType<typeof useI18n>["t"], error: unknown): string {
  const reason = errorReason(error);
  const policies = reason?.params?.policies;
  if (
    reason?.reason === "alerts.contact_point_in_use" &&
    policies !== undefined &&
    policies !== ""
  ) {
    return t("alerting.contact.inUsePolicies", { rules: reason.params?.rules ?? "0", policies });
  }
  return alertingErrorText(t, error);
}

/** Reasons about the URL, shown at its field. */
function urlReason(error: unknown): boolean {
  const reason = errorReason(error)?.reason;
  return (
    reason === "alerts.chat_url_invalid" ||
    reason === "alerts.webhook_url_invalid" ||
    reason === "alerts.webhook_url_kalzit" ||
    (reason?.startsWith("target.") ?? false)
  );
}

/** A refusal of the certificate switch shows at the switch. */
function tlsReason(error: unknown): boolean {
  const reason = errorReason(error)?.reason;
  return (
    reason !== undefined &&
    (reason.startsWith("alerts.tls_skip_") || reason.startsWith("alerts.tls_pin_"))
  );
}

function testErrorText(t: ReturnType<typeof useI18n>["t"], error: unknown): string {
  if (isApiError(error, "rate_limited")) return t("alerting.contact.testLimited");
  if (isApiError(error) && (error.status === 404 || error.status === 405)) {
    return t("alerting.contact.testMissing");
  }
  return alertingErrorText(t, error);
}

/**
 * Adds or changes a contact point (board frame 8A): mail with up to 20 recipients, or a webhook
 * with its URL, the signing secret (renewable) and how a receiver checks the signature. One
 * explicit save; the kind is fixed once saved.
 */
function ContactPointDialog({
  orgId,
  point,
  mailConfigured,
  onClose,
  onCreated,
  onRotate,
}: {
  orgId: string;
  point: ContactPoint | null;
  mailConfigured: boolean;
  onClose: () => void;
  onCreated: (name: string, secret: string | null) => void;
  onRotate: (point: ContactPoint) => void;
}) {
  const { t } = useI18n();
  const ids = useId();
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<ContactKind>(
    point?.kind ?? (mailConfigured ? "mail" : "webhook"),
  );
  const [name, setName] = useState(point?.name ?? "");
  const [language, setLanguage] = useState<"de" | "en">(point?.language ?? "de");
  const [recipients, setRecipients] = useState((point?.recipients ?? []).join("\n"));
  const [url, setUrl] = useState(point?.url ?? "");
  const [tlsSkipVerify, setTlsSkipVerify] = useState(point?.tlsSkipVerify === true);
  const [networkProfile, setNetworkProfile] = useState(point?.networkProfile ?? "");
  // The trusted certificate (D12): what the form holds, and what is stored with the version the
  // next save goes against ("Vertrauen" from a test saves at once).
  const [tlsPin, setTlsPin] = useState(point?.tlsPinSha256 ?? "");
  const [stored, setStored] = useState({
    pin: point?.tlsPinSha256 ?? "",
    version: point?.version ?? 0,
  });
  const [offer, setOffer] = useState<CertificateOffer | null>(null);
  const [trusting, setTrusting] = useState(false);
  // Slack and Teams: the stored URL is never shown again; "Ersetzen" asks for a new one.
  const [replacing, setReplacing] = useState(point === null);
  // The URL was asked for again only because the certificate switch changed.
  const [replacingForTls, setReplacingForTls] = useState(false);
  const [tlsProblem, setTlsProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A problem with the URL shows at its field.
  const [urlProblem, setUrlProblem] = useState<string | null>(null);
  const chat = kind === "slack" || kind === "teams";
  const { language: uiLanguage } = useI18n();
  const org = useCurrentOrg();
  const [tested, setTested] = useState<string | null>(null);
  const [testedUrl, setTestedUrl] = useState<string | null>(null);
  const [jira, setJira] = useState<JiraContactSettings>(
    point?.jira ?? newJiraSettings(point?.language ?? "de"),
  );
  const [token, setToken] = useState("");
  const [confirmTest, setConfirmTest] = useState(false);

  const list = recipients
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

  // Sent with every save but mail's: left out, the server would drop a trusted certificate.
  const pin = tlsPin === "" ? null : tlsPin;
  const save = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const input: ContactPointInput =
        kind === "mail"
          ? { name: name.trim(), kind, language, recipients: list }
          : kind === "jira"
            ? {
                name: name.trim(),
                kind,
                language,
                jira: cleanJiraSettings(jira),
                tlsSkipVerify,
                networkProfile,
                tlsPinSha256: pin,
                ...(token.trim() === "" ? {} : { token: token.trim() }),
              }
            : chat && !replacing
              ? {
                  name: name.trim(),
                  kind,
                  language,
                  tlsSkipVerify,
                  networkProfile,
                  tlsPinSha256: pin,
                }
              : {
                  name: name.trim(),
                  kind,
                  language,
                  url: url.trim(),
                  tlsSkipVerify,
                  networkProfile,
                  tlsPinSha256: pin,
                };
      if (point === null) return createContactPoint(orgId, input);
      return {
        point: await updateContactPoint(orgId, point.id, { ...input, version: stored.version }),
        secret: null,
      };
    },
    onSuccess: async (answer) => {
      showToast({ message: t("alerting.contact.saved", { name: answer.point.name }) });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId] });
      if (point === null) onCreated(answer.point.name, answer.secret);
      else onClose();
    },
    onError: (error) => {
      if (tlsReason(error)) setTlsProblem(alertingErrorText(t, error));
      else if (urlReason(error)) setUrlProblem(alertingErrorText(t, error));
      else setProblem(alertingErrorText(t, error));
    },
  });
  const test = useMutation({
    mutationFn: () => testContactPoint(orgId, point?.id ?? ""),
    onMutate: () => setOffer(null),
    onSuccess: (result) => {
      setTested(testText(t, result, point?.name ?? ""));
      setTestedUrl(result.issueUrl);
      // The test ran with what is stored: offer only against the stored certificate check.
      setOffer(
        point === null ? null : trustOffer(result, point.tlsSkipVerify === true, stored.pin),
      );
    },
    onError: (error) => {
      setTested(testErrorText(t, error));
      setTestedUrl(null);
    },
  });
  // "Vertrauen" saves the stored contact point with the certificate at once (D12); what the form
  // holds besides stays for its own save.
  const trust = useMutation({
    mutationFn: (sha256: string) => {
      if (point === null) throw new Error("no contact point");
      return updateContactPoint(orgId, point.id, trustInput(point, sha256, stored.version));
    },
    onSuccess: async (saved, sha256) => {
      setStored({ pin: sha256, version: saved.version });
      setTlsPin(sha256);
      setTrusting(false);
      setOffer(null);
      showToast({ message: t("alerting.contact.trustSaved", { name: saved.name }) });
      await queryClient.invalidateQueries({ queryKey: [ALERTING_KEY, orgId] });
    },
  });

  function submit() {
    if (name.trim() === "") {
      setProblem(t("alerting.contact.nameRequired"));
      return;
    }
    if (kind === "mail" && (list.length === 0 || list.length > MAX_RECIPIENTS)) {
      setProblem(t("alerting.reason.alerts.recipients_invalid", { max: MAX_RECIPIENTS }));
      return;
    }
    if (kind === "webhook" && !/^https?:\/\//i.test(url.trim())) {
      setProblem(t("alerting.reason.alerts.webhook_url_invalid"));
      return;
    }
    if (kind === "jira") {
      const clean = cleanJiraSettings(jira);
      const missing =
        !/^https?:\/\//i.test(clean.url) ||
        clean.project === "" ||
        clean.issueType === "" ||
        clean.summary === "" ||
        (clean.deployment === "cloud" && (clean.email ?? "") === "") ||
        (point === null && token.trim() === "");
      if (missing) {
        setProblem(t("alerting.jira.incomplete"));
        return;
      }
    }
    if (chat && replacing && !/^https:\/\/[^/\s]+/i.test(url.trim())) {
      setProblem(null);
      setUrlProblem(t("alerting.reason.alerts.chat_url_invalid"));
      document.getElementById(`${ids}-url`)?.focus();
      return;
    }
    setProblem(null);
    setUrlProblem(null);
    setTlsProblem(null);
    save.mutate();
  }

  return (
    <Dialog
      open
      wide
      title={point === null ? t("alerting.contact.newTitle") : point.name}
      onClose={onClose}
      footer={
        <>
          {point === null ? null : (
            <button
              type="button"
              className="button button--secondary"
              aria-disabled={test.isPending || undefined}
              onClick={() =>
                !test.isPending && (kind === "jira" ? setConfirmTest(true) : test.mutate())
              }
            >
              {t(
                kind === "mail"
                  ? "alerting.contact.testMail"
                  : kind === "jira"
                    ? "alerting.jira.test"
                    : "alerting.contact.test",
              )}
            </button>
          )}
          <span className="alert-spacer" />
          <button type="button" className="button button--secondary" onClick={onClose}>
            {t("alerting.editor.cancel")}
          </button>
          <button
            type="button"
            className="button button--primary"
            aria-disabled={save.isPending || undefined}
            onClick={() => !save.isPending && submit()}
          >
            {t("alerting.editor.save")}
          </button>
        </>
      }
    >
      <div className="alert-dialog-body">
        {point === null ? (
          <Segmented
            label={t("alerting.contact.column.kind")}
            value={kind}
            options={CONTACT_KINDS.map((value) => ({
              value,
              label: t(`alerting.contact.kind.${value}`),
            }))}
            onChange={(value) => setKind(value as ContactKind)}
          />
        ) : null}
        <ConfirmDialog
          open={confirmTest}
          title={t("alerting.jira.testTitle", { name: point?.name ?? "" })}
          confirmLabel={t("alerting.jira.testConfirm")}
          onConfirm={() => {
            setConfirmTest(false);
            test.mutate();
          }}
          onClose={() => setConfirmTest(false)}
        >
          {t("alerting.jira.testText")}
        </ConfirmDialog>
        {kind === "mail" && !mailConfigured ? (
          <p className="alert-note">
            <span>
              {t("alerting.contact.noMail")}{" "}
              <Link to="/settings/$section" params={{ section: "email" }}>
                {t("alerting.contact.toMail")}
              </Link>
            </span>
          </p>
        ) : null}
        <div className="field">
          <label className="field__label" htmlFor={`${ids}-name`}>
            {t("alerting.editor.name")}
          </label>
          <input
            id={`${ids}-name`}
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {kind === "mail" ? (
          <div className="field">
            <label className="field__label" htmlFor={`${ids}-recipients`}>
              {t("alerting.contact.recipients", { max: MAX_RECIPIENTS })}
            </label>
            <textarea
              id={`${ids}-recipients`}
              className="input input--mono alert-textarea"
              rows={4}
              value={recipients}
              disabled={!mailConfigured}
              spellCheck={false}
              aria-describedby={`${ids}-recipients-hint`}
              onChange={(event) => setRecipients(event.target.value)}
            />
            <p className="field__hint" id={`${ids}-recipients-hint`}>
              {t("alerting.contact.recipientsHint")}
            </p>
          </div>
        ) : kind === "jira" ? (
          <LazyPiece
            source={JIRA_FORM}
            props={{
              orgId,
              pointId: point?.id ?? null,
              value: jira,
              onChange: setJira,
              token,
              onToken: setToken,
              tokenStored: point !== null && point.kind === "jira",
              tlsSkipVerify,
              tlsChanged:
                point !== null &&
                point.kind === "jira" &&
                (point.tlsSkipVerify === true) !== tlsSkipVerify,
              networkProfile,
              tlsPinSha256: tlsPin,
            }}
          />
        ) : chat ? (
          <div className="field">
            <p className="field__hint">{t(`alerting.contact.${kind}Hint`)}</p>
            <label className="field__label" htmlFor={`${ids}-url`}>
              {t("alerting.contact.url")}
            </label>
            {replacing ? (
              <input
                id={`${ids}-url`}
                className="input input--mono"
                type="url"
                value={url}
                placeholder="https://"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={urlProblem === null ? undefined : true}
                aria-describedby={
                  urlProblem === null ? `${ids}-url-hint` : `${ids}-url-error ${ids}-url-hint`
                }
                onChange={(event) => setUrl(event.target.value)}
              />
            ) : (
              <div className="alert-row-actions">
                <span id={`${ids}-url`} className="alert-chip alert-chip--mono" translate="no">
                  {chatUrlText(point)}
                </span>
                <button
                  type="button"
                  className="button button--secondary button--small"
                  onClick={() => {
                    setUrl("");
                    setReplacing(true);
                  }}
                >
                  {t("alerting.contact.replace")}
                </button>
              </div>
            )}
            {urlProblem === null ? null : (
              <p className="field__error" id={`${ids}-url-error`} role="alert">
                <Icon name="alert" />
                <span>{urlProblem}</span>
              </p>
            )}
            <p className="field__hint" id={`${ids}-url-hint`}>
              {t("alerting.contact.chatSecretHint")}
            </p>
          </div>
        ) : (
          <>
            <div className="field">
              <label className="field__label" htmlFor={`${ids}-url`}>
                {t("alerting.contact.url")}
              </label>
              <input
                id={`${ids}-url`}
                className="input input--mono"
                type="url"
                value={url}
                placeholder="https://"
                spellCheck={false}
                aria-describedby={`${ids}-url-hint`}
                onChange={(event) => setUrl(event.target.value)}
              />
              {urlProblem === null ? null : (
                <p className="field__error" role="alert">
                  <Icon name="alert" />
                  <span>{urlProblem}</span>
                </p>
              )}
              <p className="field__hint" id={`${ids}-url-hint`}>
                {t("alerting.contact.urlHint")}
              </p>
              {url.trim().toLowerCase().startsWith("http://") ? (
                <p className="field__hint">{t("alerting.contact.insecure")}</p>
              ) : null}
            </div>
            {point === null ? (
              <p className="field__hint">{t("alerting.contact.secretAfterSave")}</p>
            ) : (
              <div className="field">
                <span className="field__label">{t("alerting.contact.secret")}</span>
                <div className="alert-row-actions">
                  <span className="alert-chip alert-chip--mono">••••••••</span>
                  <button
                    type="button"
                    className="button button--secondary button--small"
                    onClick={() => onRotate(point)}
                  >
                    {t("alerting.contact.rotate")}
                  </button>
                </div>
                <p className="field__hint">{t("alerting.contact.secretHint")}</p>
              </div>
            )}
          </>
        )}
        {kind === "mail" ? null : (
          <ContactNetworkField orgId={orgId} value={networkProfile} onChange={setNetworkProfile} />
        )}
        {kind === "mail" ? null : (
          <div className="alert-tls">
            <Checkbox
              id={`${ids}-tls-skip`}
              checked={tlsSkipVerify}
              aria-invalid={tlsProblem === null ? undefined : true}
              aria-describedby={tlsProblem === null ? undefined : `${ids}-tls-error`}
              onChange={(event) => {
                const next = event.currentTarget.checked;
                setTlsSkipVerify(next);
                setTlsProblem(null);
                if (!chat || point === null) return;
                const stored = point.tlsSkipVerify === true;
                // Slack and Teams keep their URL as the secret: changing the check needs it again,
                // and back at the stored value it does not.
                if (!replacing && next !== stored) {
                  setUrl("");
                  setReplacing(true);
                  setReplacingForTls(true);
                } else if (replacingForTls && next === stored) {
                  setUrl("");
                  setReplacing(false);
                  setReplacingForTls(false);
                  setUrlProblem(null);
                }
              }}
              label={t("alerting.contact.tlsSkip")}
              description={t(
                chat ? "alerting.contact.tlsSkipHintChat" : "alerting.contact.tlsSkipHint",
              )}
            />
            {tlsProblem === null ? null : (
              <Notice tone="danger" id={`${ids}-tls-error`} role="alert">
                {tlsProblem}
              </Notice>
            )}
            <div role="status">
              {tlsSkipVerify ? (
                <Notice tone="warning">{t("alerting.contact.tlsSkipWarning")}</Notice>
              ) : null}
            </div>
            <TrustedCertificateRow
              value={tlsPin}
              stored={stored.pin}
              onChange={(next) => {
                setTlsPin(next);
                setTlsProblem(null);
              }}
            />
          </div>
        )}
        <div className="field">
          <label className="field__label" htmlFor={`${ids}-language`}>
            {t("alerting.contact.language")}
          </label>
          <Select
            id={`${ids}-language`}
            value={language}
            onChange={(value) => setLanguage(value === "en" ? "en" : "de")}
          >
            <option value="de">{t("alerting.contact.german")}</option>
            <option value="en">{t("alerting.contact.english")}</option>
          </Select>
        </div>
        {kind === "jira" ? (
          <p className="alert-sub">{t("alerting.jira.content")}</p>
        ) : kind === "mail" || chat ? (
          <div className="field">
            <span className="field__label">{t("alerting.contact.content")}</span>
            <GroupedMessage
              kind={kind === "mail" ? "mail" : kind}
              group={sampleGroup(t, org?.name ?? "", uiLanguage)}
            />
            <p className="field__hint">
              {t(
                kind === "mail"
                  ? "alerting.contact.sender"
                  : kind === "slack"
                    ? "alerting.contact.slackContent"
                    : "alerting.contact.teamsContent",
              )}
            </p>
          </div>
        ) : (
          <div className="field">
            <span className="field__label">{t("alerting.contact.verify")}</span>
            <pre className="alert-code" translate="no">
              {[
                "POST /… HTTP/1.1",
                "Content-Type: application/json",
                "Kalzit-Event: firing",
                "Kalzit-Delivery: 01JCF3Q8W2…",
                "Kalzit-Signature: t=<unix>,v1=<hex>",
                "",
                `// v1 = HMAC-SHA256(secret, t + "." + body)`,
              ].join("\n")}
            </pre>
            <p className="field__hint">{t("alerting.contact.verifyHint")}</p>
          </div>
        )}
        {tested === null ? null : (
          <p className="alert-note" role="status">
            {tested}
            {testedUrl === null ? null : (
              <>
                {" "}
                <a href={testedUrl} target="_blank" rel="noreferrer noopener">
                  {t("alerting.jira.openIssue")}
                </a>
              </>
            )}
          </p>
        )}
        {offer === null ? null : (
          <div className="trust-cert-offer">
            <Button onClick={() => setTrusting(true)}>{t("datasources.tlsTrust.offer")}</Button>
          </div>
        )}
        {offer === null || !trusting ? null : (
          <TrustCertificateDialog
            offer={offer}
            busy={trust.isPending}
            error={trust.isError ? alertingErrorText(t, trust.error) : null}
            onConfirm={() => trust.mutate(offer.sha256)}
            onClose={() => {
              setTrusting(false);
              trust.reset();
            }}
          />
        )}
        {chat ? (
          <p className="field__hint">
            {t(
              point === null
                ? "alerting.contact.testAfterSave"
                : `alerting.contact.${kind}TestHint`,
            )}
          </p>
        ) : null}
        {problem === null ? null : (
          <p className="field__error" role="alert">
            <Icon name="alert" />
            <span>{problem}</span>
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** The signing secret, shown once after it was made or renewed. */
function SecretDialog({
  value,
  onClose,
}: {
  value: { name: string; secret: string } | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={value !== null}
      title={t("alerting.contact.secretTitle", { name: value?.name ?? "" })}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="button button--secondary"
            onClick={() =>
              void writeClipboard(value?.secret ?? "").then((ok) =>
                showToast({
                  message: t(ok ? "alerting.contact.copied" : "alerting.contact.copyFailed"),
                }),
              )
            }
          >
            <Icon name="copy" />
            {t("alerting.contact.copy")}
          </button>
          <button type="button" className="button button--primary" onClick={onClose}>
            {t("alerting.contact.secretDone")}
          </button>
        </>
      }
    >
      <p>{t("alerting.contact.secretText")}</p>
      <pre className="alert-code alert-secret" translate="no">
        {value?.secret ?? ""}
      </pre>
    </Dialog>
  );
}
