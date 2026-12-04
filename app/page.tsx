"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ProtocolWriter, berlinDate, berlinTime, substituteStatement } from "./protocol-writer";
import { useFolderBackup } from "./folder-backup";
import { VaultPanel, lockNow } from "../src/VaultGate";
import { KnowledgeBase } from "../src/KnowledgeBase";
import { Agent } from "../src/Agent";
import { DecisionRegister } from "../src/DecisionRegister";
import { gcm } from "@noble/ciphers/aes.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { richTextBlocks } from "./rich-text-blocks";
import { sessionQuorum, voteQuorum } from "./quorum";
import { type NameMap, alias, findNameCandidates, plainText, replaceNames } from "./pseudonymize";
import { type Formalities, emptyFormalities, formalityChecks, normalizeFormalities } from "./formalities";
import { CONFIDENTIAL_LABEL, confidentialWarning } from "./confidential";
import { closingIssues, isValidTime } from "./closing-check";
import { UNDO_SECONDS, removeTopQuestion } from "./top-removal";

type Vote = {
  yes: number;
  no: number;
  abstain: number;
  notPresent: number;
  eligible: number;
  wording: string;
};
type DialogueKind =
  "Wortbeitrag" | "Vorschlag" | "Einwand" | "Frage" | "Antwort";
type DialogueEntry = {
  id: string;
  topic?: string;
  speaker: string;
  kind: DialogueKind;
  text: string;
};
type ProtocolAttachment = {
  id: string;
  name: string;
  type: string;
  size: number;
  url: string;
  includeInPrint?: boolean;
};
type AgendaItem = {
  id: string;
  number: string;
  title: string;
  description: string;
  notes: string;
  dialogue?: DialogueEntry[];
  dialogueTopic?: string;
  attachments?: ProtocolAttachment[];
  decision: string;
  vote?: Vote;
  /** V6: vertraulich nach § 79 BetrVG */
  confidential?: boolean;
};
type LateArrival = {
  id: string;
  count: number;
  time: string;
};
type PreviousMinutesVote = {
  yes: number;
  no: number;
  notPresent: number;
};
/** Auszug nach § 34 Abs. 2 BetrVG: nur die TOPs, an denen Arbeitgeber oder Gewerkschaft teilgenommen haben. */
type ProtocolExtract = {
  recipient: "arbeitgeber" | "gewerkschaft";
  topIds: string[];
  discussion: boolean;
};
type Session = {
  id: string;
  committee: string;
  company: string;
  date: string;
  start: string;
  end: string;
  location: string;
  chair: string;
  recorder: string;
  isSpecialSession: boolean;
  invitationSentOnTime: boolean;
  formalities: Formalities;
  fixedMembers: number;
  absentFixed: number;
  substituteMembers: number;
  lateArrivals: LateArrival[];
  previousMinutesReference: string;
  previousMinutesVote: PreviousMinutesVote;
  guests: string;
  dialoguePersons: string[];
  extraNotes: string;
  attachments: ProtocolAttachment[];
  agenda: AgendaItem[];
  status: "Entwurf" | "Abgeschlossen";
};
type RecoveryVersion = {
  id: string;
  createdAt: string;
};

const makeId = () =>
  Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, "0")).join("");

const freshSession = (): Session => ({
  id: makeId(),
  committee: "Betriebsrat",
  company: "",
  date: berlinDate(),
  start: berlinTime(),
  end: "",
  location: "Sitzungsraum",
  chair: "",
  recorder: "",
  isSpecialSession: false,
  invitationSentOnTime: false,
  formalities: emptyFormalities(),
  fixedMembers: 0,
  absentFixed: 0,
  substituteMembers: 0,
  lateArrivals: [],
  previousMinutesReference: "",
  previousMinutesVote: { yes: 0, no: 0, notPresent: 0 },
  guests: "",
  dialoguePersons: [],
  extraNotes: "",
  attachments: [],
  status: "Entwurf",
  agenda: [
    {
      id: makeId(),
      number: "1",
      title: "Eröffnung und Feststellung der Beschlussfähigkeit",
      description:
        "Eröffnung der Sitzung und Prüfung, ob der Betriebsrat beschlussfähig ist.",
      notes: "",
      decision: "",
    },
    {
      id: makeId(),
      number: "2",
      title: "Genehmigung der Tagesordnung",
      description: "Beratung und Genehmigung der vorliegenden Tagesordnung.",
      notes: "",
      decision: "",
    },
    {
      id: makeId(),
      number: "3",
      title: "Genehmigung der letzten Sitzungsniederschrift",
      description:
        "Prüfung und Genehmigung der Niederschrift der vorherigen Sitzung.",
      notes: "",
      decision: "",
    },
  ],
});

const enc = new TextEncoder();
const dec = new TextDecoder();
const toB64 = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(b)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function deriveKey(password: string, salt: Uint8Array) {
  return pbkdf2(sha256, enc.encode(password), salt, { c: 310000, dkLen: 32 });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("protokollpilot-vault", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("vault");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function dbGet(key: string) {
  const db = await openDb();
  return new Promise<any>((res, rej) => {
    const r = db.transaction("vault").objectStore("vault").get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function dbSet(key: string, value: any) {
  const db = await openDb();
  return new Promise<void>((res, rej) => {
    const t = db.transaction("vault", "readwrite");
    t.objectStore("vault").put(value, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[c]!,
  );
const decodeBasicEntities = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'");
const richTextHtml = (value: string) => {
  if (!decodeBasicEntities(value.replace(/<[^>]*>/g, "")).trim())
    return "Keine Wortbeiträge festgehalten.";
  return escapeHtml(decodeBasicEntities(value))
    .replace(
      /&lt;(\/?)(p|div|br|strong|b|em|i|u|ul|ol|li|h4|blockquote)&gt;/gi,
      "<$1$2>",
    )
    .replace(/\r?\n/g, "<br>");
};
const editorNotesHtml = (value: string) =>
  /<\/?(?:p|div|br|strong|b|em|i|u|ul|ol|li|h4|blockquote)>/i.test(value)
    ? richTextHtml(value)
    : escapeHtml(value).replace(/\r?\n/g, "<br>");
const noteTextLength = (value: string) =>
  decodeBasicEntities(value.replace(/<[^>]*>/g, "")).trim().length;
const dialogueTextLength = (items: DialogueEntry[] | undefined) =>
  (items || []).reduce(
    (total, entry) => total + entry.speaker.length + entry.text.length,
    0,
  );
const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};
const lines = (s: string) =>
  s
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

function normalizeSession(value: any): Session {
  const base = freshSession();
  const normalizeAttachment = (attachment: any): ProtocolAttachment | null => {
    const normalized = {
      id: String(attachment?.id || ""),
      name: String(attachment?.name || "Anlage"),
      type: String(attachment?.type || "application/octet-stream"),
      size: Math.max(0, Number(attachment?.size || 0)),
      url: String(attachment?.url || ""),
      includeInPrint: attachment?.includeInPrint !== false,
    };
    return normalized.id && normalized.url ? normalized : null;
  };
  const legacyTopAttachments = Array.isArray(value?.agenda)
    ? value.agenda.flatMap((item: any) =>
        Array.isArray(item?.attachments) ? item.attachments : [],
      )
    : [];
  const normalizedAttachments = [
    ...(Array.isArray(value?.attachments) ? value.attachments : []),
    ...legacyTopAttachments,
  ]
    .map(normalizeAttachment)
    .filter((attachment): attachment is ProtocolAttachment =>
      Boolean(attachment),
    );
  const attachments = Array.from(
    new Map(
      normalizedAttachments.map((attachment) => [attachment.id, attachment]),
    ).values(),
  );
  return {
    ...base,
    ...value,
    isSpecialSession: Boolean(value?.isSpecialSession),
    invitationSentOnTime: value?.invitationSentOnTime === true,
    formalities: normalizeFormalities(value?.formalities),
    fixedMembers: Math.max(
      0,
      Number(value?.fixedMembers ?? lines(value?.attendees || "").length),
    ),
    absentFixed: Math.min(
      Math.max(
        0,
        Number(value?.fixedMembers ?? lines(value?.attendees || "").length),
      ),
      Math.max(
        0,
        Number(value?.absentFixed ?? lines(value?.absentees || "").length),
      ),
    ),
    substituteMembers: Math.max(0, Number(value?.substituteMembers ?? 0)),
    lateArrivals: Array.isArray(value?.lateArrivals)
      ? value.lateArrivals.map((entry: any) => ({
          id: entry.id || makeId(),
          count: Math.max(1, Number(entry.count || 1)),
          time: String(entry.time || ""),
        }))
      : [],
    previousMinutesReference: String(value?.previousMinutesReference || ""),
    extraNotes: String(value?.extraNotes || ""),
    previousMinutesVote: {
      yes: Math.max(0, Number(value?.previousMinutesVote?.yes || 0)),
      no: Math.max(0, Number(value?.previousMinutesVote?.no || 0)),
      notPresent: Math.max(
        0,
        Number(value?.previousMinutesVote?.notPresent || 0),
      ),
    },
    dialoguePersons: Array.isArray(value?.dialoguePersons)
      ? Array.from(
          new Set(
            value.dialoguePersons
              .map((name: unknown) => String(name || "").trim())
              .filter(Boolean),
          ),
        ).slice(0, 50)
      : [],
    attachments,
    agenda: (value?.agenda || base.agenda).map((item: AgendaItem) => ({
      ...item,
      description: item.description || "",
      dialogueTopic: String(item.dialogueTopic || ""),
      dialogue: Array.isArray(item.dialogue)
        ? item.dialogue
            .map((entry: any) => ({
              id: String(entry?.id || makeId()),
              speaker: String(entry?.speaker || "Ein Mitglied").trim(),
              topic: String(entry?.topic || "").trim(),
              kind: [
                "Wortbeitrag",
                "Vorschlag",
                "Einwand",
                "Frage",
                "Antwort",
              ].includes(entry?.kind)
                ? entry.kind
                : "Wortbeitrag",
              text: String(entry?.text || "").trim(),
            }))
            .filter((entry: DialogueEntry) => entry.text)
        : [],
      attachments: [],
    })),
  };
}

export default function Home() {
  const [session, setSession] = useState<Session>(freshSession);
  const [appMode, setAppMode] = useState<"home" | "workspace">("home");
  const [sessionReady, setSessionReady] = useState(false);
  const [active, setActive] = useState(0);
  const [tab, setTab] = useState<
    "sitzung" | "daten" | "protokoll" | "archiv" | "beschluesse" | "wissen" | "agent" | "schutz"
  >("sitzung");
  const [menuOpen, setMenuOpen] = useState(true);
  const [agendaOpen, setAgendaOpen] = useState(true);
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [descriptionOpen, setDescriptionOpen] = useState(true);
  const [dialoguePanelOpen, setDialoguePanelOpen] = useState(true);
  const [extraNotesOpen, setExtraNotesOpen] = useState(true);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [startingNewSession, setStartingNewSession] = useState(false);
  const [completingSession, setCompletingSession] = useState(false);
  const [closingDialog, setClosingDialog] = useState<{ end: string } | null>(null);
  const [exportingWord, setExportingWord] = useState(false);
  const [pseudoDialog, setPseudoDialog] = useState<{
    rows: { name: string; alias: string; use: boolean }[];
    manual: string;
    done: NameMap | null;
  } | null>(null);
  const [extractDialog, setExtractDialog] = useState<ProtocolExtract | null>(
    null,
  );
  const [profile, setProfile] = useState<any>(undefined);
  const [authGateReady, setAuthGateReady] = useState(false);
  const [sessionAuthenticated, setSessionAuthenticated] = useState(false);
  const [account, setAccount] = useState<{
    email: string;
    fullName?: string | null;
  } | null>(null);
  const [archives, setArchives] = useState<any[]>([]);
  const writer = useRef(new ProtocolWriter()).current;
  const pendingNew = useRef<Session | null>(null);
  const [archivePage, setArchivePage] = useState(1);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveError, setArchiveError] = useState("");
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveQuery, setArchiveQuery] = useState({q:"",from:"",to:"",trash:"0"});
  const archiveRequest = useRef(0);
  const archiveSelection = useRef({page:1,q:"",from:"",to:"",trash:"0"});
  const [pendingDeletions, setPendingDeletions] = useState<{id:string}[]>([]);
  const [pendingImport, setPendingImport] = useState<{id:string; agenda:AgendaItem[]} | null>(null);
  const [transitionBusy, setTransitionBusy] = useState(false);
  const transitionRef = useRef(false);
  const uploadTaskRef = useRef<Promise<void> | null>(null);
  const importDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (pendingImport && importDialog.current && !importDialog.current.open) importDialog.current.showModal();
  }, [pendingImport]);
  const [openRecoveryId, setOpenRecoveryId] = useState<string | null>(null);
  const [recoveryVersions, setRecoveryVersions] = useState<
    Record<string, RecoveryVersion[]>
  >({});
  const [loadingRecoveryId, setLoadingRecoveryId] = useState<string | null>(
    null,
  );
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(
    null,
  );
  const [lastAutoSavedAt, setLastAutoSavedAt] = useState<Date | null>(null);
  const [autoSaveState, setAutoSaveState] = useState<
    "bereit" | "pausiert" | "speichert" | "gespeichert" | "fehler"
  >("bereit");
  const [password, setPassword] = useState("");
  const [locked, setLocked] = useState(false);
  const [hasVault, setHasVault] = useState(false);
  const [notice, setNotice] = useState("");
  const [removedTop, setRemovedTop] = useState<{ sessionId: string; number: string; title: string } | null>(null);
  const removedTopRef = useRef<{ sessionId: string; top: AgendaItem; index: number; timer: number } | null>(null);
  const [showVote, setShowVote] = useState(false);
  const [showHandwriting, setShowHandwriting] = useState(false);
  const [ocrText, setOcrText] = useState("");
  const [ocrImage, setOcrImage] = useState("");
  const [ocrFileName, setOcrFileName] = useState("");
  const [ocrStatus, setOcrStatus] = useState("Foto auswählen");
  const [ocrProgress, setOcrProgress] = useState(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestSessionRef = useRef(session);
  const autoSaveEnabledRef = useRef(false);
  const autoSavePausedRef = useRef(false);
  const suppressNextDirtyRef = useRef(false);
  const autoSaveDirtyRef = useRef(true);
  const autoSaveInFlightRef = useRef(false);
  const recoveryInFlightRef = useRef(false);
  const recoveryRetryTimerRef = useRef<number | null>(null);
  const lastSavedPayloadRef = useRef("");
  const folderBackupControls = useFolderBackup(() =>
    autoSaveEnabledRef.current && !writer.blocked.has(latestSessionRef.current.id)
      ? latestSessionRef.current : null);

  useEffect(() => {
    // Die Anmeldung übernimmt der lokale Tresor (src/VaultGate.tsx):
    // Diese Ansicht wird erst nach dem Entsperren angezeigt.
    setSessionAuthenticated(true);
    setDialoguePanelOpen(
      sessionStorage.getItem("protokollpilot-dialogue-panel") !== "closed",
    );
    setAuthGateReady(true);
  }, []);

  useEffect(() => {
    latestSessionRef.current = session;
    if (suppressNextDirtyRef.current) {
      suppressNextDirtyRef.current = false;
      return;
    }
    autoSavePausedRef.current = false;
    autoSaveDirtyRef.current = true;
    setAutoSaveState((state) => (state === "pausiert" ? "bereit" : state));
  }, [session]);

  useEffect(() => {
    autoSaveEnabledRef.current =
      sessionAuthenticated &&
      Boolean(profile) &&
      !locked &&
      appMode === "workspace" &&
      sessionReady;
  }, [sessionAuthenticated, profile, locked, appMode, sessionReady]);

  function toggleDialoguePanel() {
    setDialoguePanelOpen((open) => {
      const next = !open;
      sessionStorage.setItem(
        "protokollpilot-dialogue-panel",
        next ? "open" : "closed",
      );
      return next;
    });
  }

  useEffect(() => {
    fetch("/api/profile")
      .then((r) => r.json())
      .then((data) => {
        setProfile(data.profile);
        setAccount(data.account);
      })
      .catch(() => setProfile(null));
  }, []);
  async function loadArchives(page = archiveSelection.current.page, query = archiveSelection.current) {
    const sequence = ++archiveRequest.current;
    archiveSelection.current = {page, q:query.q, from:query.from, to:query.to,trash:query.trash};
    setArchiveLoading(true);
    setArchiveError("");
    try {
      const response = await fetch("/api/protocols?" + new URLSearchParams({...query, page:String(page)}), {cache:"no-store"});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Archiv konnte nicht geladen werden.");
      if (sequence !== archiveRequest.current) return;
      setArchives(data.protocols || []);
      setArchivePage(data.page);
      setArchiveTotal(data.total);
      setPendingDeletions(data.pendingDeletions || []);
    } catch (error) {
      if (sequence === archiveRequest.current) setArchiveError(error instanceof Error ? error.message : "Archiv nicht erreichbar. Bitte erneut versuchen.");
    } finally {if (sequence === archiveRequest.current) setArchiveLoading(false);}
  }

  async function persist(value: Session, options: {create?:boolean; recovery?:boolean} = {}) {
    const data = await writer.save(value, options);
    const payload = serializedProtocol(value);
    if (serializedProtocol(latestSessionRef.current) === payload) {
      lastSavedPayloadRef.current = payload;
      autoSaveDirtyRef.current = false;
      setLastAutoSavedAt(new Date(data.updatedAt));
    }
    return data;
  }

  async function flushSession() {
    await uploadTaskRef.current;
    await writer.queue;
    if (!sessionReady || !autoSaveDirtyRef.current) return true;
    return saveProtocol(latestSessionRef.current);
  }

  async function navigate(destination: "home" | "archiv" | "beschluesse") {
    if (transitionRef.current) return;
    transitionRef.current = true; setTransitionBusy(true);
    try {
      if (!writer.blocked.has(latestSessionRef.current.id) && !await flushSession()) return;
      setPendingImport(null);
      setAppMode(destination === "home" ? "home" : "workspace");
      if (destination === "archiv") {setTab("archiv"); void loadArchives();}
      if (destination === "beschluesse") setTab("beschluesse");
    } finally {transitionRef.current = false; setTransitionBusy(false);}
  }

  async function openProtocol(id: string) {
    if (transitionRef.current) return;
    transitionRef.current = true; setTransitionBusy(true);
    try {
      if (writer.blocked.has(latestSessionRef.current.id)) {
        if (!window.confirm("Ungespeicherte Eingaben werden beim Laden verworfen. Hast du sie bereits als Datei gesichert?")) return;
      } else if (!await flushSession()) return;
      const response = await fetch("/api/protocols?id=" + encodeURIComponent(id), {cache:"no-store"});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Protokoll konnte nicht geöffnet werden.");
      const loaded = normalizeSession(data.protocol.session);
      writer.revisions.set(id, data.protocol.revision); writer.blocked.delete(id); writer.pending.delete(id);
      pauseAutoSaveForSavedSession(loaded, true);
      setSession(loaded); setSessionReady(true); setActive(0); setTab("protokoll");
      setNotice("Protokoll geladen");
    } catch (error) {setNotice(error instanceof Error ? error.message : "Protokoll konnte nicht geöffnet werden. Bitte erneut versuchen.");}
    finally {transitionRef.current = false; setTransitionBusy(false);}
  }

  function downloadUnsaved() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(latestSessionRef.current, null, 2)], {type:"application/json"}));
    const link = document.createElement("a"); link.href=url; link.download="Protokoll-Eingaben.json"; link.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function serializedProtocol(value: Session) {
    return JSON.stringify({ id: value.id, session: value });
  }

  function pauseAutoSaveForSavedSession(
    value: Session,
    suppressUpcomingSessionEffect = false,
  ) {
    const payload = serializedProtocol(value);
    latestSessionRef.current = value;
    lastSavedPayloadRef.current = payload;
    autoSaveDirtyRef.current = false;
    autoSavePausedRef.current = true;
    suppressNextDirtyRef.current = suppressUpcomingSessionEffect;
    setLastAutoSavedAt(null);
    setAutoSaveState("pausiert");
  }

  async function autoSaveCurrentSession() {
    if (
      !autoSaveEnabledRef.current ||
      transitionRef.current || writer.blocked.has(latestSessionRef.current.id) ||
      autoSavePausedRef.current ||
      autoSaveInFlightRef.current
    )
      return;
    const current = latestSessionRef.current;
    if (!current?.id) return;
    const payload = serializedProtocol(current);
    if (!autoSaveDirtyRef.current || payload === lastSavedPayloadRef.current)
      return;

    autoSaveInFlightRef.current = true;
    setAutoSaveState("speichert");
    try {
      const data = await persist(current);
      if (serializedProtocol(latestSessionRef.current) === payload) {
        lastSavedPayloadRef.current = payload;
        autoSaveDirtyRef.current = false;
      }
      if (autoSavePausedRef.current) {
        setAutoSaveState("pausiert");
      } else {
        setLastAutoSavedAt(
          data.updatedAt ? new Date(data.updatedAt) : new Date(),
        );
        setAutoSaveState("gespeichert");
      }
    } catch (error) {
      autoSaveDirtyRef.current = true;
      setAutoSaveState("fehler");
      setNotice(error instanceof Error ? error.message : "Automatische Speicherung fehlgeschlagen. Bitte erneut versuchen.");
    } finally {
      autoSaveInFlightRef.current = false;
    }
  }

  async function saveRecoveryVersion() {
    if (
      !autoSaveEnabledRef.current ||
      autoSavePausedRef.current ||
      recoveryInFlightRef.current || transitionRef.current || writer.blocked.has(latestSessionRef.current.id)
    )
      return;
    const current = latestSessionRef.current;
    if (!current?.id) return;
    recoveryInFlightRef.current = true;
    try {
      await persist(current, {recovery:true});
      if (recoveryRetryTimerRef.current) {
        window.clearTimeout(recoveryRetryTimerRef.current);
        recoveryRetryTimerRef.current = null;
      }
    } catch (error) {
      console.error("ProtokollPilot Recovery-Sicherung fehlgeschlagen:", error);
      if (!recoveryRetryTimerRef.current) {
        recoveryRetryTimerRef.current = window.setTimeout(() => {
          recoveryRetryTimerRef.current = null;
          void saveRecoveryVersion();
        }, 5000);
      }
    } finally {
      recoveryInFlightRef.current = false;
    }
  }

  useEffect(() => {
    const autoSaveTimer = window.setInterval(() => {
      void autoSaveCurrentSession();
    }, 1000);
    const recoveryTimer = window.setInterval(() => {
      void saveRecoveryVersion();
    }, 60000);
    return () => {
      window.clearInterval(autoSaveTimer);
      window.clearInterval(recoveryTimer);
      if (recoveryRetryTimerRef.current)
        window.clearTimeout(recoveryRetryTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const emergencySave = (event?: Event) => {
      if (!autoSaveEnabledRef.current || !autoSaveDirtyRef.current) return;
      void autoSaveCurrentSession();
      if (event?.type === "beforeunload") { event.preventDefault(); (event as BeforeUnloadEvent).returnValue = ""; }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") emergencySave();
    };
    window.addEventListener("beforeunload", emergencySave);
    window.addEventListener("pagehide", emergencySave);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", emergencySave);
      window.removeEventListener("pagehide", emergencySave);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  async function saveProtocol(value: Session, options: {create?:boolean; recovery?:boolean} = {}) {
    setNotice("Protokoll wird gespeichert …");
    try {
      await persist(value, options);
      setNotice("Verschlüsselt gespeichert");
      void loadArchives();
      return true;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Speichern fehlgeschlagen – Sitzung bleibt geöffnet");
      setAutoSaveState("fehler");
      return false;
    }
  }
  async function completeSession(end: string) { await guardedTransition(() => completeSessionImpl(end)); }
  async function completeSessionImpl(end: string) {
    if (completingSession) return;
    const finished: Session = {
      ...latestSessionRef.current,
      status: "Abgeschlossen",
      end: end || latestSessionRef.current.end || berlinTime(),
    };
    latestSessionRef.current = finished;
    setSession(finished);
    setCompletingSession(true);
    const saved = await saveProtocol(finished);
    if (saved) {
      pauseAutoSaveForSavedSession(finished);
      setTab("protokoll");
      setNotice("Sitzung abgeschlossen und gespeichert");
    } else {
      autoSavePausedRef.current = false;
      autoSaveDirtyRef.current = true;
      setNotice(
        "Abschluss konnte noch nicht gespeichert werden – neuer Versuch läuft",
      );
    }
    setCompletingSession(false);
  }
  async function loadRecoveryVersions(protocolId: string) {
    const willOpen = openRecoveryId !== protocolId;
    setOpenRecoveryId(willOpen ? protocolId : null);
    if (!willOpen) return;
    setLoadingRecoveryId(protocolId);
    try {
      const response = await fetch(
        `/api/protocols?id=${encodeURIComponent(protocolId)}&versions=1`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Recovery-Versionen nicht verfügbar");
      const data = (await response.json()) as {
        versions?: RecoveryVersion[];
      };
      setRecoveryVersions((current) => ({
        ...current,
        [protocolId]: data.versions || [],
      }));
    } catch {
      setNotice("Frühere Versionen konnten nicht geladen werden");
    } finally {
      setLoadingRecoveryId(null);
    }
  }

  async function restoreRecoveryVersion(
    protocolId: string,
    version: RecoveryVersion,
  ) {
    await guardedTransition(() => restoreRecoveryVersionImpl(protocolId, version));
  }
  async function restoreRecoveryVersionImpl(
    protocolId: string,
    version: RecoveryVersion,
  ) {
    const versionTime = new Date(version.createdAt).toLocaleString("de-DE");
    if (
      !window.confirm(
        `Soll der Sitzungsstand vom ${versionTime} wiederhergestellt werden? Der aktuelle Entwurf wird dadurch ersetzt.`,
      )
    )
      return;
    setRestoringVersionId(version.id);
    try {
      const response = await fetch(
        `/api/protocols?id=${encodeURIComponent(protocolId)}&versionId=${encodeURIComponent(version.id)}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("Recovery-Version nicht verfügbar");
      const data = await response.json();
      if (!await flushSession()) return;
      writer.revisions.set(protocolId, data.revision);
      const currentResponse = await fetch(`/api/protocols?id=${encodeURIComponent(protocolId)}`);
      if (!currentResponse.ok) throw new Error("Aktueller Stand nicht verfügbar");
      const currentData = await currentResponse.json();
      writer.revisions.set(protocolId, currentData.protocol.revision);
      await persist(normalizeSession(currentData.protocol.session), {recovery:true});
      const restored = normalizeSession({
        ...data.version?.session,
        id: protocolId,
      });
      const saved = await saveProtocol(restored);
      if (!saved)
        throw new Error("Wiederherstellung konnte nicht gespeichert werden");
      setSession(restored);
      setSessionReady(true);
      setAppMode("workspace");
      setActive(0);
      setOpenRecoveryId(null);
      setTab("protokoll");
      setNotice(`Version vom ${versionTime} wiederhergestellt`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Frühere Version konnte nicht wiederhergestellt werden");
    } finally {
      setRestoringVersionId(null);
    }
  }
  async function guardedTransition(action: () => Promise<void>) {
    if (transitionRef.current) return;
    transitionRef.current=true; setTransitionBusy(true);
    try {await uploadTaskRef.current; await action();} finally {transitionRef.current=false;setTransitionBusy(false);}
  }
  async function startNewSession() {await guardedTransition(startNewSessionImpl);}
  async function startNewSessionImpl() {
    if (startingNewSession) return;
    if (
      sessionReady &&
      !window.confirm(
        "Die aktuelle Sitzung wird zuerst gespeichert. Anschließend wird eine neue, leere Sitzung geöffnet. Möchtest du fortfahren?",
      )
    )
      return;
    setStartingNewSession(true);
    if (sessionReady) {
      const currentSaved = await saveProtocol(latestSessionRef.current);
      if (!currentSaved) {
        setStartingNewSession(false);
        window.alert(
          "Die aktuelle Sitzung konnte nicht gespeichert werden. Deshalb wurde keine neue Sitzung angelegt.",
        );
        return;
      }
    }
    const nextSession = pendingNew.current || freshSession();
    pendingNew.current = nextSession;
    nextSession.committee = session.committee;
    nextSession.company = session.company;
    nextSession.location = session.location;
    nextSession.chair = session.chair;
    nextSession.recorder = session.recorder;
    const draftCreated = await saveProtocol(nextSession, {create:true});
    if (!draftCreated) {
      setStartingNewSession(false);
      window.alert(
        "Der Zwischenspeicher für die neue Sitzung konnte nicht angelegt werden. Bitte versuche es erneut.",
      );
      return;
    }
    pendingNew.current = null;
    // New sessions start with autosave active, even before the first edit.
    // The initial draft is already saved; subsequent changes reuse its ID.
    latestSessionRef.current = nextSession;
    lastSavedPayloadRef.current = serializedProtocol(nextSession);
    autoSavePausedRef.current = false;
    autoSaveDirtyRef.current = false;
    suppressNextDirtyRef.current = true;
    autoSaveEnabledRef.current =
      sessionAuthenticated && Boolean(profile) && !locked;
    setLastAutoSavedAt(new Date());
    setAutoSaveState("gespeichert");
    setSession(nextSession);
    setSessionReady(true);
    setAppMode("workspace");
    setActive(0);
    setTab("sitzung");
    setShowVote(false);
    setShowHandwriting(false);
    setDescriptionOpen(true);
    setStartingNewSession(false);
    setNotice("Neue Sitzung angelegt – automatische Speicherung aktiv");
  }

  function openArchiveFromHome() { void navigate("archiv"); }

  async function deleteProtocol(id: string, sessionDate: string) {
    const displayDate = sessionDate.split("-").reverse().join(".");
    if (
      !window.confirm(
        `Soll das Protokoll vom ${displayDate} in den Papierkorb verschoben werden? Du kannst es dort wiederherstellen.`,
      )
    )
      return;
    await performDelete(id);
  }

  async function restoreDeletedProtocol(id: string) {
    await guardedTransition(async () => {
      try {
        const response = await fetch("/api/protocols", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"restore",id})});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Wiederherstellung fehlgeschlagen.");
        setNotice("Protokoll mit Anlagen und früheren Versionen wiederhergestellt. Du findest es unter „Gespeicherte Protokolle“.");
        await loadArchives();
      } catch(error) {setNotice(error instanceof Error ? error.message : "Wiederherstellung fehlgeschlagen. Bitte erneut versuchen.");}
    });
  }
  async function purgeProtocol(id: string) {
    if (!window.confirm("Protokoll, Anlagen und frühere Versionen endgültig löschen? Danach ist keine Wiederherstellung möglich.")) return;
    await performDelete(id,true);
  }
  async function performDelete(id: string, purge = false) {
    await guardedTransition(() => performDeleteImpl(id,purge));
  }
  async function performDeleteImpl(id: string, purge = false) {
    if (!purge && latestSessionRef.current.id === id && !await flushSession()) return;
    const wasBlocked = writer.blocked.has(id);
    writer.blocked.add(id);
    try {
      await writer.queue;
      const response = await fetch("/api/protocols?id=" + encodeURIComponent(id) + (purge ? "&purge=1" : ""), {method:"DELETE"});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Protokoll konnte nicht gelöscht werden.");
      writer.pending.delete(id);
      setArchives(items => items.filter(item => item.id !== id));
      if (latestSessionRef.current.id === id) {
        autoSaveEnabledRef.current = false; autoSaveDirtyRef.current = false;
        suppressNextDirtyRef.current = true;
        const empty = freshSession(); latestSessionRef.current=empty; setSession(empty);
        setSessionReady(false); setActive(0);
        if (saveTimer.current) clearTimeout(saveTimer.current);
        await dbSet("session", null);
      }
      setNotice(data.cleanupPending ? data.error : data.trashed ? "Protokoll in den Papierkorb verschoben – Wiederherstellung möglich" : "Protokoll und Anlagen dauerhaft gelöscht");
      await loadArchives();
    } catch (error) {
      if (!wasBlocked) writer.blocked.delete(id);
      setNotice(error instanceof Error ? error.message : "Löschen fehlgeschlagen. Bitte erneut versuchen.");
    }
  }

  useEffect(() => {
    dbGet("session").then((v) => {
      setHasVault(!!v);
      // Der Zugang ist bereits über den Tresor beim Start geschützt; hier keinen veralteten Passwort-Hinweis anzeigen.
      setNotice("");
    });
  }, []);
  useEffect(() => {
    if (locked || !password || !sessionReady || writer.blocked.has(session.id)) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      const salt = randomBytes(16),
        iv = randomBytes(12);
      const key = deriveKey(password, salt);
      const cipher = gcm(key, iv).encrypt(enc.encode(JSON.stringify(session)));
      if (writer.blocked.has(session.id) || latestSessionRef.current.id !== session.id) return;
      await dbSet("session", {
        salt: toB64(salt),
        iv: toB64(iv),
        cipher: toB64(cipher),
      });
      setHasVault(true);
      setNotice("Verschlüsselt lokal gespeichert");
    }, 450);
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [session, locked, password]);

  async function unlock() {
    if (password.length < 10) {
      setNotice("Bitte mindestens 10 Zeichen verwenden.");
      return;
    }
    const saved = await dbGet("session");
    if (!saved) {
      setLocked(false);
      setNotice("Lokaler Tresor erstellt");
      return;
    }
    try {
      const key = deriveKey(password, fromB64(saved.salt));
      const plain = gcm(key, fromB64(saved.iv)).decrypt(fromB64(saved.cipher));
      setSession(normalizeSession(JSON.parse(dec.decode(plain))));
      setLocked(false);
      setNotice("Tresor geöffnet");
    } catch {
      setNotice("Passwort falsch – die Daten bleiben verschlüsselt.");
    }
  }

  function update(patch: Partial<Session>) {
    setSession((s) => ({ ...s, ...patch }));
  }
  /** Alle Texte der Sitzung, in denen Namen vorkommen können (ohne Vorsitz und Protokollführung, die unterschreiben). */
  function pseudonymTexts(s: Session) {
    return [
      s.extraNotes,
      s.guests,
      ...s.agenda.flatMap((a) => [
        a.title,
        a.description,
        a.notes,
        a.decision,
        a.vote?.wording || "",
        a.dialogueTopic || "",
        ...(a.dialogue || []).flatMap((d) => [d.speaker, d.text, d.topic || ""]),
      ]),
    ];
  }
  function openPseudonymDialog() {
    const names = findNameCandidates(pseudonymTexts(session), session.dialoguePersons);
    setPseudoDialog({
      rows: names.map((name, i) => ({ name, alias: alias(i), use: true })),
      manual: "",
      done: null,
    });
  }
  /** Vorher eine wiederherstellbare Version speichern, dann ersetzen. */
  async function pseudonymize(map: NameMap) {
    if (transitionRef.current) return;
    transitionRef.current = true; setTransitionBusy(true);
    try {
      await persist(latestSessionRef.current, { recovery: true });
      applyPseudonyms(map);
      setPseudoDialog((d) => (d ? { ...d, done: map } : d));
    } catch {
      setNotice("Sicherungsversion konnte nicht gespeichert werden – es wurde nichts ersetzt.");
    } finally {
      transitionRef.current = false; setTransitionBusy(false);
    }
  }
  function applyPseudonyms(map: NameMap) {
    const plain = (t: string) => replaceNames(t, map);
    const html = (t: string) => replaceNames(t, map, true);
    setSession((s) => ({
      ...s,
      extraNotes: html(s.extraNotes),
      guests: plain(s.guests),
      dialoguePersons: Array.from(new Set(s.dialoguePersons.map(plain))),
      agenda: s.agenda.map((a) => ({
        ...a,
        title: plain(a.title),
        description: plain(a.description),
        notes: html(a.notes),
        decision: plain(a.decision),
        dialogueTopic: a.dialogueTopic === undefined ? undefined : plain(a.dialogueTopic),
        vote: a.vote ? { ...a.vote, wording: plain(a.vote.wording) } : a.vote,
        dialogue: a.dialogue?.map((d) => ({
          ...d,
          speaker: plain(d.speaker),
          text: plain(d.text),
          topic: d.topic === undefined ? undefined : plain(d.topic),
        })),
      })),
    }));
  }
  function updateTop(patch: Partial<AgendaItem>, idx = active) {
    setSession((s) => ({
      ...s,
      agenda: s.agenda.map((a, i) => (i === idx ? { ...a, ...patch } : a)),
    }));
  }
  async function uploadAttachments(files: FileList | File[]) {
    if (uploadTaskRef.current || transitionRef.current) return;
    const task = uploadAttachmentsImpl(files);
    uploadTaskRef.current = task;
    try {await task;} finally {uploadTaskRef.current = null;}
  }
  async function uploadAttachmentsImpl(files: FileList | File[]) {
    const selectedFiles = Array.from(files);
    if (!selectedFiles.length || uploadingAttachment) return;
    const sessionId = session.id;
    const topId = "sitzungsanlagen";
    setUploadingAttachment(true);
    setNotice(
      `${selectedFiles.length} Anlage(n) werden geschützt gespeichert …`,
    );
    let uploaded = 0;
    for (const file of selectedFiles) {
      if (file.size > 15 * 1024 * 1024) {
        setNotice(`${file.name} ist größer als 15 MB und wurde übersprungen.`);
        continue;
      }
      try {
        const response = await fetch(
          `/api/attachments?sessionId=${encodeURIComponent(sessionId)}&topId=${encodeURIComponent(topId)}`,
          {
            method: "POST",
            headers: {
              "content-type": file.type || "application/octet-stream",
              "x-file-name": encodeURIComponent(file.name),
            },
            body: file,
          },
        );
        const data = await response.json();
        if (!response.ok || !data.attachment)
          throw new Error(data.error || "Upload fehlgeschlagen");
        const attachment = {
          ...(data.attachment as ProtocolAttachment),
          includeInPrint: true,
        };
        if (latestSessionRef.current.id !== sessionId || writer.blocked.has(sessionId)) {
          const cleanup = await fetch(attachment.url, {method:"DELETE"});
          if (!cleanup.ok) throw new Error("Sitzung gewechselt. Die Anlage wurde nicht zugeordnet; bitte die Anlagen der ursprünglichen Sitzung prüfen.");
          throw new Error("Sitzung gewechselt. Bitte die Anlage in der gewünschten Sitzung erneut hochladen.");
        }
        latestSessionRef.current = {
          ...latestSessionRef.current,
          attachments: [...latestSessionRef.current.attachments, attachment],
        };
        autoSaveDirtyRef.current = true;
        setSession((value) => value.id === sessionId ? {
          ...value, attachments: [...value.attachments, attachment],
        } : value);
        uploaded += 1;
      } catch (error) {
        setNotice(
          error instanceof Error
            ? `${file.name}: ${error.message}`
            : `${file.name} konnte nicht gespeichert werden.`,
        );
      }
    }
    setUploadingAttachment(false);
    if (uploaded)
      setNotice(
        `${uploaded} Sitzungsanlage${uploaded === 1 ? "" : "n"} hinzugefügt`,
      );
  }

  async function removeAttachment(attachment: ProtocolAttachment) {
    if (!window.confirm(`Anlage „${attachment.name}“ wirklich entfernen?`))
      return;
    const response = await fetch(attachment.url, { method: "DELETE" });
    if (!response.ok) {
      setNotice("Die Anlage konnte nicht entfernt werden.");
      return;
    }
    update({
      attachments: session.attachments.filter(
        (item) => item.id !== attachment.id,
      ),
    });
    setNotice("Anlage entfernt");
  }
  function setAttachmentPrintSelection(
    attachmentId: string,
    includeInPrint: boolean,
  ) {
    update({
      attachments: session.attachments.map((attachment) =>
        attachment.id === attachmentId
          ? { ...attachment, includeInPrint }
          : attachment,
      ),
    });
  }
  function focusMeetingSection(id: string) {
    document.getElementById(id)?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }
  function appendTaskTemplate() {
    const task =
      "<p><strong>Aufgabe:</strong> Verantwortlich: … · Frist: …</p>";
    updateTop({
      notes: noteTextLength(current.notes)
        ? editorNotesHtml(current.notes) + task
        : task,
    });
    setTimeout(() => focusMeetingSection("discussion-step"), 0);
  }
  function addLateArrival() {
    setSession((s) => ({
      ...s,
      lateArrivals: [...s.lateArrivals, { id: makeId(), count: 1, time: "" }],
    }));
  }
  function updateLateArrival(id: string, patch: Partial<LateArrival>) {
    setSession((s) => ({
      ...s,
      lateArrivals: s.lateArrivals.map((entry) =>
        entry.id === id ? { ...entry, ...patch } : entry,
      ),
    }));
  }
  function removeLateArrival(id: string) {
    setSession((s) => ({
      ...s,
      lateArrivals: s.lateArrivals.filter((entry) => entry.id !== id),
    }));
  }
  function addTop() {
    const n = session.agenda.length + 1;
    setSession((s) => ({
      ...s,
      agenda: [
        ...s.agenda,
        {
          id: makeId(),
          number: String(n),
          title: "Neuer Tagesordnungspunkt",
          description: "",
          notes: "",
          decision: "",
        },
      ],
    }));
    setActive(session.agenda.length);
  }
  async function deleteTopAttachments(sessionId: string, top: AgendaItem) {
    await Promise.allSettled(
      (top.attachments || []).map((attachment) =>
        fetch(
          `/api/attachments?sessionId=${encodeURIComponent(sessionId)}&topId=${encodeURIComponent(top.id)}&id=${encodeURIComponent(attachment.id)}`,
          { method: "DELETE" },
        ),
      ),
    );
  }
  function finalizeRemovedTop() {
    const pending = removedTopRef.current;
    if (!pending) return;
    removedTopRef.current = null;
    window.clearTimeout(pending.timer);
    setRemovedTop(null);
    void deleteTopAttachments(pending.sessionId, pending.top);
  }
  function removeTop(idx: number) {
    if (session.agenda.length === 1) return;
    const top = session.agenda[idx];
    const question = removeTopQuestion({
      number: top.number,
      title: top.title,
      hasNotes: noteTextLength(top.notes) > 0 || (top.dialogue || []).length > 0,
      hasDecision: Boolean(top.decision.trim()),
      hasVote: Boolean(top.vote),
      attachments: (top.attachments || []).length,
    });
    if (!window.confirm(question)) return;
    finalizeRemovedTop();
    const pending = {
      sessionId: session.id,
      top,
      index: idx,
      timer: window.setTimeout(finalizeRemovedTop, UNDO_SECONDS * 1000),
    };
    removedTopRef.current = pending;
    setRemovedTop({ sessionId: session.id, number: top.number, title: top.title });
    setSession((s) => ({
      ...s,
      agenda: s.agenda
        .filter((_, i) => i !== idx)
        .map((a, i) => ({ ...a, number: String(i + 1) })),
    }));
    setActive(Math.max(0, idx - 1));
  }
  function undoRemoveTop() {
    const pending = removedTopRef.current;
    if (!pending) return;
    removedTopRef.current = null;
    window.clearTimeout(pending.timer);
    setRemovedTop(null);
    if (latestSessionRef.current.id !== pending.sessionId) return;
    setSession((s) => {
      const agenda = [...s.agenda];
      agenda.splice(Math.min(pending.index, agenda.length), 0, pending.top);
      return { ...s, agenda: agenda.map((a, i) => ({ ...a, number: String(i + 1) })) };
    });
    setActive(Math.min(pending.index, session.agenda.length));
  }

  async function importAgenda(file: File) {
    const importSessionId = session.id;
    const name = file.name.toLowerCase();
    let text = "";
    try {
      if (name.endsWith(".docx")) {
        const mammoth = await import("mammoth/mammoth.browser");
        text = (
          await mammoth.extractRawText({
            arrayBuffer: await file.arrayBuffer(),
          })
        ).value;
      } else if (name.endsWith(".pdf")) {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.mjs",
          import.meta.url,
        ).toString();
        const pdf = await pdfjs.getDocument({
          data: new Uint8Array(await file.arrayBuffer()),
        }).promise;
        for (let i = 1; i <= pdf.numPages; i++) {
          const c = await (await pdf.getPage(i)).getTextContent();
          text +=
            "\n" +
            c.items.map((x: any) => x.str + (x.hasEOL ? "\n" : " ")).join("");
        }
      } else text = await file.text();
      const raw = text
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean);
      const agenda: AgendaItem[] = [];
      for (const line of raw) {
        const match = line.match(/^(?:TOP\s*)?(\d+(?:\.\d+)*)[\.:)]?\s+(.+)$/i);
        if (match)
          agenda.push({
            id: makeId(),
            number: match[1],
            title: match[2],
            description: "",
            notes: "",
            decision: "",
          });
        else if (agenda.length)
          agenda[agenda.length - 1].description +=
            (agenda[agenda.length - 1].description ? "\n" : "") + line;
      }
      if (!agenda.length && raw.length)
        raw.slice(0, 30).forEach((line, i) =>
          agenda.push({
            id: makeId(),
            number: String(i + 1),
            title: line,
            description: "",
            notes: "",
            decision: "",
          }),
        );
      if (!agenda.length) throw new Error();
      if (latestSessionRef.current.id !== importSessionId) {setNotice("Sitzung gewechselt. Bitte Import in der gewünschten Sitzung erneut starten."); return;}
      setPendingImport({id:importSessionId, agenda});
    } catch {
      setNotice(
        "Die Datei konnte nicht gelesen werden. Du kannst die Tagesordnung auch als Textdatei einfügen.",
      );
    }
  }

  async function applyAgendaImport(replaceExisting: boolean) {
    if (!pendingImport || transitionRef.current) return;
    if (pendingImport.id !== latestSessionRef.current.id) {setPendingImport(null); return;}
    if (replaceExisting && !window.confirm("Alle bisherigen TOPs samt Notizen und Beschlüssen ersetzen? Zuvor wird eine wiederherstellbare Version gespeichert.")) return;
    transitionRef.current=true; setTransitionBusy(true);
    try {
      const current = latestSessionRef.current;
      await persist(current, {recovery:true});
      const agenda = replaceExisting ? pendingImport.agenda : [...current.agenda, ...pendingImport.agenda];
      const next = {...current, agenda:agenda.map((item,index)=>({...item,number:String(index+1)}))};
      latestSessionRef.current=next; autoSaveDirtyRef.current=true;
      setSession(next); setActive(0); setPendingImport(null);
      await persist(next);
      setNotice("Tagesordnung übernommen. Vorheriger Stand unter „Frühere Versionen“ verfügbar.");
    } catch(error) {setNotice(error instanceof Error ? error.message : "Import konnte nicht gespeichert werden.");}
    finally {transitionRef.current=false;setTransitionBusy(false);}
  }

  async function recognizeHandwriting(file: File) {
    const isPdf =
      file.type === "application/pdf" ||
      file.name.toLowerCase().endsWith(".pdf");
    if (!file.type.startsWith("image/") && !isPdf) {
      setOcrStatus("Bitte ein Foto oder eine PDF-Datei auswählen.");
      return;
    }
    if (ocrImage) URL.revokeObjectURL(ocrImage);
    setOcrFileName(file.name);
    setOcrImage(isPdf ? "" : URL.createObjectURL(file));
    setOcrText("");
    setOcrProgress(0);
    setOcrStatus(
      isPdf
        ? "PDF wird lokal geprüft …"
        : "Handschrifterkennung wird vorbereitet …",
    );
    try {
      let source: File | HTMLCanvasElement = file;
      let pdf: any = null;
      let pageCount = 1;
      if (isPdf) {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.mjs",
          import.meta.url,
        ).toString();
        pdf = await pdfjs.getDocument({
          data: new Uint8Array(await file.arrayBuffer()),
        }).promise;
        pageCount = Math.min(pdf.numPages, 25);
        let embedded = "";
        for (let i = 1; i <= pageCount; i++) {
          setOcrProgress(Math.round((i / pageCount) * 45));
          setOcrStatus(`PDF-Text wird geprüft · Seite ${i} von ${pageCount}`);
          const content = await (await pdf.getPage(i)).getTextContent();
          const pageText = content.items
            .map((item: any) => item.str + (item.hasEOL ? "\n" : " "))
            .join("")
            .trim();
          if (pageText) embedded += (embedded ? "\n\n" : "") + pageText;
        }
        if (
          embedded.replace(/\s/g, "").length > Math.min(120, pageCount * 30)
        ) {
          setOcrText(embedded.replace(/\n{3,}/g, "\n\n").trim());
          setOcrProgress(100);
          setOcrStatus(
            pdf.numPages > 25
              ? "Text aus den ersten 25 PDF-Seiten erkannt – bitte kontrollieren."
              : "PDF-Text erkannt – bitte kontrollieren.",
          );
          return;
        }
      }
      const { createWorker, OEM, PSM } = await import("tesseract.js");
      let currentPage = 1;
      const worker = await createWorker("deu", OEM.LSTM_ONLY, {
        workerPath: `${import.meta.env.BASE_URL}tesseract/worker.min.js`,
        langPath: `${import.meta.env.BASE_URL}tesseract/lang/`,
        corePath: `${import.meta.env.BASE_URL}tesseract/core/tesseract-core-lstm.wasm.js`,
        logger: (message: any) => {
          if (typeof message.progress === "number")
            setOcrProgress(
              Math.round(
                ((currentPage - 1 + message.progress) / pageCount) * 100,
              ),
            );
          const labels: Record<string, string> = {
            loading: "Modul wird geladen",
            "loading tesseract core": "Texterkennung wird geladen",
            "initializing tesseract": "Texterkennung wird gestartet",
            "loading language traineddata":
              "Deutsches Sprachmodell wird geladen",
            "initializing api": "Sprachmodell wird vorbereitet",
            "recognizing text": "Handschrift wird gelesen",
          };
          const base =
            labels[message.status] || "Handschrift wird verarbeitet …";
          setOcrStatus(
            isPdf && pageCount > 1
              ? `${base} · Seite ${currentPage} von ${pageCount}`
              : base,
          );
        },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: "1",
      });
      let recognized = "";
      if (isPdf && pdf) {
        for (currentPage = 1; currentPage <= pageCount; currentPage++) {
          const page = await pdf.getPage(currentPage),
            viewport = page.getViewport({ scale: 2 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d", { willReadFrequently: true });
          if (!context) continue;
          await page.render({ canvasContext: context, viewport, canvas })
            .promise;
          source = canvas;
          const result = await worker.recognize(source);
          const pageText = result.data.text.trim();
          if (pageText) recognized += (recognized ? "\n\n" : "") + pageText;
        }
      } else {
        recognized = (await worker.recognize(source)).data.text.trim();
      }
      await worker.terminate();
      recognized = recognized.replace(/\n{3,}/g, "\n\n").trim();
      setOcrText(recognized);
      setOcrProgress(100);
      setOcrStatus(
        recognized
          ? "Text erkannt – bitte kontrollieren."
          : "Es konnte kein Text sicher erkannt werden.",
      );
    } catch {
      setOcrStatus(
        "Die Datei konnte nicht ausgewertet werden. Bitte ein schärferes Foto oder eine andere PDF versuchen.",
      );
    }
  }

  function applyHandwriting(mode: "append" | "replace") {
    if (!ocrText.trim()) return;
    const imported = `<p>${escapeHtml(ocrText.trim()).replace(/\r?\n/g, "<br>")}</p>`;
    updateTop({
      notes:
        mode === "append" && noteTextLength(current.notes)
          ? editorNotesHtml(current.notes) + imported
          : imported,
    });
    setShowHandwriting(false);
    setNotice("Handschrift in die Live-Notizen übernommen");
    if (ocrImage) URL.revokeObjectURL(ocrImage);
    setOcrImage("");
    setOcrFileName("");
    setOcrText("");
    setOcrProgress(0);
  }

  const present = useMemo(
    () =>
      Math.max(
        0,
        session.fixedMembers - session.absentFixed + session.substituteMembers,
      ),
    [session.fixedMembers, session.absentFixed, session.substituteMembers],
  );
  const quorum = sessionQuorum(
    session.fixedMembers,
    session.absentFixed,
    session.substituteMembers,
  );
  const hasQuorum = quorum.state === "gegeben";
  /** Niederschrift als HTML; mit extract nur ein Auszug nach § 34 Abs. 2 BetrVG (ausgewählte TOPs). */
  const buildProtocolHtml = useCallback((extract?: ProtocolExtract) => {
    const formatDate = (value: string) => {
      const parts = value.split("-");
      return parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : value;
    };
    const printableAttachments = session.attachments.filter(
      (attachment) => attachment.includeInPrint !== false,
    ).length;
    const sessionAttachmentsHtml = session.attachments.length
      ? `<section class="protocolSection sessionAttachmentsSection${printableAttachments ? "" : " noPrintableAttachments"}"><div class="sectionHeading"><span>ANL</span><h2>Sitzungsanlagen</h2></div><div class="contentBlock protocolAttachments">${session.attachments
          .map((attachment) => {
            const printClass =
              attachment.includeInPrint === false ? " excludeFromPrint" : "";
            const printNote =
              attachment.includeInPrint === false
                ? '<span class="attachmentPrintNote">Nicht für den Ausdruck ausgewählt</span>'
                : "";
            if (attachment.type.startsWith("image/"))
              return `<figure class="protocolImageAttachment${printClass}"><img src="${escapeHtml(attachment.url)}" alt="${escapeHtml(attachment.name)}"><figcaption>${escapeHtml(attachment.name)} · ${formatFileSize(attachment.size)} ${printNote}</figcaption></figure>`;
            if (attachment.type === "application/pdf")
              return `<section class="protocolPdfAttachment${printClass}" data-pdf-url="${escapeHtml(attachment.url)}"><div class="protocolAttachmentTitle"><strong>${escapeHtml(attachment.name)}</strong><span>PDF · ${formatFileSize(attachment.size)}</span>${printNote}</div><div class="pdfViewer"><object data="${escapeHtml(attachment.url)}" type="application/pdf"><a href="${escapeHtml(attachment.url)}">PDF öffnen</a></object></div></section>`;
            return `<p class="protocolFileAttachment${printClass}"><strong>Anlage:</strong> <a href="${escapeHtml(attachment.url)}">${escapeHtml(attachment.name)}</a> <span>(${escapeHtml(attachment.type.split("/").pop()?.toUpperCase() || "DATEI")}, ${formatFileSize(attachment.size)})</span>${printNote}</p>`;
          })
          .join("")}</div></section>`
      : "";
    const extraNotesHtml = noteTextLength(session.extraNotes)
      ? `<section class="protocolSection extraNotesSection"><div class="sectionHeading"><span>EXT</span><h2>Gespräche außerhalb der Tagesordnung</h2></div><div class="contentBlock extraNotesBlock">${richTextHtml(session.extraNotes)}</div></section>`
      : "";
    const tops = session.agenda
      .filter((a) => !extract || extract.topIds.includes(a.id))
      .map((a) => {
        const voteAccepted = Boolean(a.vote && a.vote.yes > a.vote.no);
        const dialogueHtml = (a.dialogue || [])
          .map(
            (entry, index, entries) =>
              `${entry.topic?.trim() && (index === 0 || entry.topic.trim() !== (entries[index - 1].topic || "").trim()) ? `<h4>${escapeHtml(entry.topic.trim())}</h4>` : ""}<p class="protocolDialogue"><strong>${escapeHtml(entry.speaker)}:</strong><span>${escapeHtml(entry.kind)}</span>${escapeHtml(entry.text).replace(/\n/g, "<br>")}</p>`,
          )
          .join("");
        const discussionHtml = `${noteTextLength(a.notes) ? `<div class="freeDiscussionNotes">${richTextHtml(a.notes)}</div>` : ""}${dialogueHtml}`;
        const voteBlock = a.vote
          ? `<div class="contentBlock voteBlock"><div class="contentLabel">Abstimmung</div><div class="voteStats"><div class="voteStat voteYes"><strong>${a.vote.yes}</strong><span>Ja</span></div><div class="voteStat voteNo"><strong>${a.vote.no}</strong><span>Nein</span></div><div class="voteStat voteAbstain"><strong>${a.vote.abstain}</strong><span>Enthaltungen</span></div><div class="voteStat voteAbsent"><strong>${a.vote.notPresent ?? 0}</strong><span>Nicht anwesend</span></div></div><p class="voteOutcome ${voteAccepted ? "voteAccepted" : "voteRejected"}">Ergebnis: ${voteAccepted ? "angenommen" : "nicht angenommen"}</p></div>`
          : "";
        return `<section class="topBlock"><div class="topHeading"><span class="topNumber">TOP ${escapeHtml(a.number)}</span><h2>${escapeHtml(a.title)}</h2></div>${a.confidential ? `<p class="confidentialNote">${CONFIDENTIAL_LABEL}</p>` : ""}${a.description ? `<div class="contentBlock descriptionBlock"><div class="contentLabel">Beschreibung / Grundlage</div><p>${escapeHtml(a.description).replace(/\n/g, "<br>")}</p></div>` : ""}${extract && !extract.discussion ? "" : `<div class="contentBlock discussionBlock"><div class="contentLabel">Diskussion</div><div class="discussionNotes">${discussionHtml || "Keine Wortbeiträge festgehalten."}</div></div>`}${a.decision ? `<div class="contentBlock decisionBlock"><div class="contentLabel">Beschluss</div><p>${escapeHtml(a.decision).replace(/\n/g, "<br>")}</p></div>` : ""}${voteBlock}</section>`;
      })
      .join("");
    const lateArrivals = session.lateArrivals.length
      ? `<section class="protocolSection late"><div class="sectionHeading"><span>Hinweis</span><h2>Später eingetroffene Mitglieder</h2></div><ul>${session.lateArrivals
          .map(
            (entry) =>
              `<li>${entry.count} ${entry.count === 1 ? "Mitglied" : "Mitglieder"}${entry.time ? ` um ${escapeHtml(entry.time)} Uhr` : " – Uhrzeit noch offen"}</li>`,
          )
          .join("")}</ul></section>`
      : "";
    const minutesVote = session.previousMinutesVote;
    const minutesAccepted = minutesVote.yes > minutesVote.no;
    const reference = session.previousMinutesReference.trim()
      ? ` vom ${escapeHtml(session.previousMinutesReference.trim())}`
      : "";
    const standardOpening = `<section class="protocolSection openingSection"><div class="sectionHeading"><span>Start</span><h2>Sitzungseröffnung</h2></div><div class="statementList"><p>Der Betriebsratsvorsitzende eröffnet die Sitzung um ${escapeHtml(session.start || "–")} Uhr.</p><p class="quorumStatement"><strong>${session.fixedMembers === 0 ? "Die Beschlussfähigkeit nach § 33 BetrVG kann noch nicht geprüft werden, da die Zahl der festen Gremiummitglieder nicht eingetragen ist." : hasQuorum ? "Es wird festgestellt, dass die Beschlussfähigkeit nach § 33 BetrVG gegeben ist." : "Es wird festgestellt, dass die Beschlussfähigkeit nach § 33 BetrVG nicht gegeben ist."}</strong></p><p>${session.invitationSentOnTime ? "Die Einladung mit Tagesordnung wurde den Mitgliedern rechtzeitig zugesandt." : "Die rechtzeitige Zusendung der Einladung mit Tagesordnung ist noch nicht bestätigt."}</p></div><div class="legalNotice"><div class="contentLabel">Anwesenheitsnachweis</div><p>Der Niederschrift ist gemäß § 34 Abs. 1 Satz 3 BetrVG eine Anwesenheitsliste beizufügen, in die sich jeder Teilnehmer eigenhändig einträgt. Mitglieder, die mittels Video- oder Telefonkonferenz teilnehmen, bestätigen ihre Teilnahme gemäß § 34 Abs. 1 Satz 4 BetrVG gegenüber dem Vorsitzenden in Textform; die Bestätigung wird der Niederschrift beigefügt.</p></div><div class="subSection"><h3>I. Erklärung gegenüber dem/den Ersatzmitglied(ern)</h3><p>${escapeHtml(substituteStatement(session.substituteMembers))}</p></div></section>`;
    const minutesApproval = `<section class="protocolSection approvalSection"><div class="sectionHeading"><span>II</span><h2>Besprechung und Genehmigung der Protokolle der letzten Sitzungen</h2></div><div class="voteStats approvalVotes"><div class="voteStat voteYes"><strong>${minutesVote.yes}</strong><span>Ja</span></div><div class="voteStat voteNo"><strong>${minutesVote.no}</strong><span>Nein</span></div><div class="voteStat voteAbsent"><strong>${minutesVote.notPresent}</strong><span>Nicht anwesend</span></div></div>${minutesAccepted ? `<p class="voteOutcome voteAccepted">Somit werden die Protokolle${reference} angenommen.</p>` : ""}</section>`;
    const protocolHeading = `${extract ? "Auszug aus der " : ""}${session.isSpecialSession
      ? `Sitzungsniederschrift – Sondersitzung des ${escapeHtml(session.committee)}`
      : `Sitzungsniederschrift des ${escapeHtml(session.committee)}`}`;
    const extractNote = extract
      ? `<section class="protocolSection"><div class="legalNotice"><div class="contentLabel">Auszug nach § 34 Abs. 2 BetrVG</div><p>Dieser Auszug enthält nur die Tagesordnungspunkte, an denen ${extract.recipient === "arbeitgeber" ? "der Arbeitgeber teilgenommen hat" : "Beauftragte der Gewerkschaft teilgenommen haben"}${extract.discussion ? "" : ", und davon nur Beschlusswortlaut und Abstimmung"}. Die übrige Niederschrift ist nicht Bestandteil dieses Auszugs.</p></div></section>`
      : "";
    return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>${session.isSpecialSession ? "Sondersitzung" : "Sitzungsniederschrift"} ${session.date}</title><style>
@page{size:A4;margin:16mm 15mm 18mm;@bottom-center{content:"Seite " counter(page) " von " counter(pages);font:9pt Arial,sans-serif;color:#525a64}}*{box-sizing:border-box}body{max-width:820px;margin:36px auto;padding:0 8px;color:#171b20;font:10.5pt/1.5 Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}.documentHeader{padding-bottom:20px;border-bottom:3px solid #1f4e8c}.documentHeaderTop{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:12px}.documentEyebrow{margin:0;color:#536072;font-size:8.5pt;font-weight:700;letter-spacing:.12em;text-transform:uppercase}.sessionBadge{display:inline-block;padding:4px 9px;border-radius:99px;background:#13294b;color:#fff;font-size:8pt;font-weight:700;letter-spacing:.06em}.documentHeader h1{max-width:680px;margin:0;color:#14263e;font-size:21pt;line-height:1.15}.documentDate{margin:10px 0 0;color:#576271;font-size:10pt}.overview{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:20px 0 28px}.overviewCard{border:1px solid #d7dbe0;border-radius:8px;overflow:hidden}.overviewCard h2{margin:0;padding:8px 12px;background:#edf0f4;color:#13294b;font-size:9pt;letter-spacing:.08em;text-transform:uppercase}.metaRows{padding:7px 12px}.metaRow{display:grid;grid-template-columns:42% 58%;gap:8px;padding:5px 0;border-bottom:1px solid #edeff1}.metaRow:last-child{border-bottom:0}.metaRow b{color:#525a64;font-size:8.5pt}.metaRow span{overflow-wrap:anywhere}.protocolSection{margin:25px 0}.sectionHeading{display:grid;grid-template-columns:34px 1fr;align-items:start;gap:10px;padding-bottom:8px;border-bottom:1px solid #bfc6cf;break-after:avoid}.openingSection .sectionHeading{grid-template-columns:46px 1fr}.sectionHeading>span{display:grid;place-items:center;min-height:28px;border-radius:5px;background:#13294b;color:#fff;font-size:9pt;font-weight:700}.sectionHeading h2{margin:2px 0 0;color:#13294b;font-size:14pt;line-height:1.25}.statementList p{position:relative;margin:0;padding:9px 10px 9px 28px;border-bottom:1px solid #edeff1}.statementList p:before{content:'✓';position:absolute;left:7px;color:#1f4e8c;font-weight:700}.quorumStatement{background:#f1f4f7}.legalNotice,.subSection{margin-top:12px;padding:12px 14px;border:1px solid #dce0e5;border-radius:7px}.legalNotice{border-left:4px solid #76879d;background:#f7f8f9}.contentLabel{margin-bottom:6px;color:#455262;font-size:8.5pt;font-weight:700;letter-spacing:.08em;text-transform:uppercase}.legalNotice p,.subSection p,.contentBlock p{margin:0}.subSection h3{margin:0 0 6px;color:#27384f;font-size:10.5pt}.late{padding:12px 14px;border:1px solid #ddcfab;border-left:4px solid #b68726;border-radius:7px;background:#fbf8f0}.late .sectionHeading{grid-template-columns:52px 1fr;border-bottom-color:#e5dcc3}.late .sectionHeading>span{background:#8b691f}.late ul{margin:10px 0 0;padding-left:22px}.topBlock{margin:26px 0;border:1px solid #cbd1d8;border-radius:9px;overflow:hidden}.topHeading{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:12px;padding:12px 14px;background:#13294b;color:#fff;break-after:avoid}.topNumber{padding:4px 7px;border:1px solid #ffffff66;border-radius:5px;font-size:8.5pt;font-weight:700;white-space:nowrap}.topHeading h2{margin:0;color:#fff;font-size:13pt;line-height:1.3}.contentBlock{padding:12px 14px;border-top:1px solid #dfe2e7;break-inside:avoid}.contentBlock:first-of-type{border-top:0}.descriptionBlock{background:#f3f5f7}.descriptionBlock p{color:#384250}.discussionBlock{min-height:62px}.discussionNotes:empty:after,.discussionNotes p:empty:after{content:'Keine Notizen erfasst.';color:#878c93;font-style:italic}.discussionNotes p:first-child{margin-top:0}.discussionNotes p:last-child{margin-bottom:0}.discussionNotes h4{margin:14px 0 6px;color:#13294b;font-size:12pt;break-after:avoid}.discussionNotes blockquote{margin:9px 0;padding:7px 10px;border-left:3px solid #7c8ea6;background:#f1f3f5}.freeDiscussionNotes{margin-bottom:7px}.protocolDialogue{margin:0;padding:4px 0 4px 8px;border-bottom:1px solid #e5e8eb;border-left:2px solid #788ba5;line-height:1.35;break-inside:avoid}.protocolDialogue:last-child{border-bottom:0}.protocolDialogue strong{margin-right:5px;color:#13294b}.protocolDialogue span{display:inline-block;margin-right:6px;padding:1px 5px;border-radius:3px;background:#edf0f3;color:#5a626c;font-size:7pt;font-weight:700;text-transform:uppercase;vertical-align:1px}.extraNotesBlock{padding:12px 14px;border:1px solid #dbdfe4;border-left:4px solid #6e839f;border-radius:7px;background:#f7f8fa}.extraNotesBlock h4{margin:14px 0 6px;color:#13294b;font-size:12pt;break-after:avoid}.extraNotesBlock blockquote{margin:9px 0;padding:7px 10px;border-left:3px solid #7c8ea6;background:#edf0f4}.protocolAttachments{background:#fbfbfc}.protocolImageAttachment{display:inline-block;width:calc(50% - 8px);margin:5px 8px 8px 0;vertical-align:top;break-inside:avoid}.protocolImageAttachment img{display:block;width:100%;max-height:190px;border:1px solid #d8dbe0;border-radius:4px;object-fit:contain}.protocolImageAttachment figcaption{margin-top:3px;color:#666c73;font-size:7.5pt}.protocolPdfAttachment{margin:8px 0;border:1px solid #d8dce2;border-radius:6px;overflow:hidden;break-inside:avoid}.protocolAttachmentTitle{display:flex;align-items:center;gap:8px;padding:7px 9px;background:#edf0f4;font-size:8.5pt}.protocolAttachmentTitle span{color:#646b74;font-size:7.5pt}.pdfViewer object{display:block;width:100%;height:440px;border:0}.pdfPageCanvas{display:block;width:100%;height:auto;margin:0 auto 8px;border-bottom:1px solid #d8dbe0;break-after:page}.attachmentPrintNote{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:3px;background:#f4e9d3;color:#7c5d22;font-size:7pt;font-weight:700}.protocolFileAttachment{margin:4px 0;padding:4px 7px;border-left:2px solid #77889e;background:#f2f4f6;font-size:8.5pt}.protocolFileAttachment a{color:#13294b;font-weight:700}.protocolFileAttachment span{color:#6f747b}.decisionBlock{border-left:4px solid #1f4e8c;background:#edf1f6}.confidentialNote{margin:0;padding:7px 14px;background:#fdf0d8;border-bottom:1px solid #e7c37f;color:#7a4a00;font-size:9pt;font-weight:700}.voteBlock{background:#fafafb}.voteStats{display:grid;grid-template-columns:repeat(4,1fr);gap:7px}.approvalVotes{grid-template-columns:repeat(3,1fr);margin-top:12px}.voteStat{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid #dfe2e5;border-radius:6px}.voteStat strong{font-size:15pt;line-height:1}.voteStat span{color:#525861;font-size:8.5pt}.voteYes{border-left:4px solid #25835f}.voteNo{border-left:4px solid #ad5148}.voteAbstain{border-left:4px solid #a18343}.voteAbsent{border-left:4px solid #68798c}.voteOutcome{margin:10px 0 0;padding:8px 10px;border-radius:5px;font-weight:700}.voteAccepted{background:#e6f3ed;color:#185c44}.voteRejected{background:#f7e9e7;color:#843e38}.signatures{display:grid;grid-template-columns:1fr 1fr;gap:55px;margin-top:62px;padding-top:12px;break-inside:avoid}.signature{padding-top:36px;border-bottom:1px solid #282e36}.signatureRole{display:block;padding:7px 0 0;color:#535962;font-size:8.5pt}.signatureName{display:block;color:#171b20;font-weight:700}.documentFooter{margin-top:34px;padding-top:8px;border-top:1px solid #d7dadf;color:#7a8581;font-size:8pt;text-align:center}p,li{orphans:3;widows:3}@media print{body{max-width:none;margin:0;padding:0}.topHeading,.sectionHeading,.contentLabel{break-after:avoid}.overviewCard,.voteStats,.signatures{break-inside:avoid}.topBlock{break-inside:auto}.excludeFromPrint,.noPrintableAttachments{display:none!important}.attachmentPrintNote{display:none}.pdfViewer object{display:none}.protocolPdfAttachment{break-inside:auto}.documentFooter{position:relative}}
</style></head><body><header class="documentHeader"><div class="documentHeaderTop"><p class="documentEyebrow">${extract ? "Auszug · § 34 Abs. 2 BetrVG" : "Sitzungsniederschrift"}</p>${session.isSpecialSession ? '<span class="sessionBadge">SONDERSITZUNG</span>' : ""}</div><h1>${protocolHeading}</h1><p class="documentDate">${escapeHtml(formatDate(session.date))} · ${escapeHtml(session.start || "–")} bis ${escapeHtml(session.end || "offen")} Uhr · ${escapeHtml(session.location || "Ort nicht eingetragen")}</p></header><div class="overview"><section class="overviewCard"><h2>Sitzungsdaten</h2><div class="metaRows"><div class="metaRow"><b>Unternehmen</b><span>${escapeHtml(session.company) || "–"}</span></div><div class="metaRow"><b>Sitzungsart</b><span>${session.isSpecialSession ? "Sondersitzung" : "Reguläre Sitzung"}</span></div><div class="metaRow"><b>Datum</b><span>${escapeHtml(formatDate(session.date)) || "–"}</span></div><div class="metaRow"><b>Ort</b><span>${escapeHtml(session.location) || "–"}</span></div></div></section>${extract ? "" : `<section class="overviewCard"><h2>Verantwortung &amp; Anwesenheit</h2><div class="metaRows"><div class="metaRow"><b>Vorsitz</b><span>${escapeHtml(session.chair) || "–"}</span></div><div class="metaRow"><b>Protokollführung</b><span>${escapeHtml(session.recorder) || "–"}</span></div><div class="metaRow"><b>Anwesend gesamt</b><span>${present}</span></div><div class="metaRow"><b>Feste Mitglieder</b><span>${session.fixedMembers}</span></div><div class="metaRow"><b>Nicht anwesend</b><span>${session.absentFixed}</span></div><div class="metaRow"><b>Ersatzmitglieder</b><span>${session.substituteMembers}</span></div><div class="metaRow"><b>Gäste</b><span>${escapeHtml(session.guests).replace(/\n/g, ", ") || "–"}</span></div></div></section>`}</div>${extract ? extractNote : standardOpening + lateArrivals + minutesApproval}${tops}${extract ? "" : extraNotesHtml + sessionAttachmentsHtml}<div class="signatures"><div class="signature"><span class="signatureName">${escapeHtml(session.chair) || " "}</span><span class="signatureRole">Vorsitz</span></div><div class="signature"><span class="signatureName">${escapeHtml(session.recorder) || " "}</span><span class="signatureRole">Protokollführer/in</span></div></div><footer class="documentFooter">Sitzungsniederschrift · ${escapeHtml(session.committee)} · ${escapeHtml(formatDate(session.date))}</footer></body></html>`;
  }, [session, present, hasQuorum]);
  const protocolHtml = useMemo(() => buildProtocolHtml(), [buildProtocolHtml]);
  async function downloadWordProtocol() {
    if (exportingWord) return;
    const confidentialText = confidentialWarning(session.agenda, "Die Word-Datei");
    if (confidentialText && !window.confirm(confidentialText)) return;
    setExportingWord(true);
    setNotice("Bearbeitbare Word-Datei wird erstellt …");
    try {
      const {
        AlignmentType,
        Document,
        Footer,
        HeadingLevel,
        ImageRun,
        Packer,
        PageNumber,
        Paragraph,
        TextRun,
      } = await import("docx");
      const formatDate = (value: string) => {
        const parts = value.split("-");
        return parts.length === 3
          ? `${parts[2]}.${parts[1]}.${parts[0]}`
          : value;
      };
      const richTextParagraphs = (value: string) => {
        if (!noteTextLength(value)) return [];
        // Formatierung (fett, kursiv, unterstrichen, Listen, Zwischenüberschriften) bleibt erhalten.
        return richTextBlocks(richTextHtml(value)).map((block) => {
          const runs = block.runs.map((run) => new TextRun({ text: run.text, bold: run.bold || block.kind === "ueberschrift", italics: run.italic || block.kind === "zitat", underline: run.underline ? {} : undefined }));
          if (block.kind === "punkt") return new Paragraph({ children: runs, bullet: { level: 0 }, spacing: { after: 60 } });
          if (block.kind === "nummer") return new Paragraph({ children: [new TextRun(`${block.number}. `), ...runs], indent: { left: 360, hanging: 360 }, spacing: { after: 60 } });
          if (block.kind === "zitat") return new Paragraph({ children: runs, indent: { left: 567 }, spacing: { after: 110 } });
          return new Paragraph({ children: runs, spacing: { before: block.kind === "ueberschrift" ? 120 : 0, after: 110 } });
        });
      };
      const heading = (text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel] = HeadingLevel.HEADING_1) =>
        new Paragraph({
          text,
          heading: level,
          spacing: {
            before: level === HeadingLevel.HEADING_1 ? 320 : 180,
            after: 100,
          },
        });
      const line = (label: string, value: string | number) =>
        new Paragraph({
          children: [
            new TextRun({ text: `${label}: `, bold: true }),
            new TextRun(value === "" ? "–" : String(value)),
          ],
          spacing: { after: 70 },
        });
      const children: any[] = [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 130 },
          children: [
            new TextRun({
              text: session.isSpecialSession
                ? "Sitzungsniederschrift – Sondersitzung"
                : "Sitzungsniederschrift",
              bold: true,
              size: 34,
              color: "174F3F",
            }),
          ],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 300 },
          children: [
            new TextRun({
              text: `${session.committee} · ${formatDate(session.date)} · ${session.start || "–"} bis ${session.end || "offen"} Uhr`,
              size: 20,
              color: "536A62",
            }),
          ],
        }),
        heading("Sitzungsdaten"),
        line("Unternehmen", session.company),
        line("Gremium", session.committee),
        line(
          "Sitzungsart",
          session.isSpecialSession ? "Sondersitzung" : "Reguläre Sitzung",
        ),
        line("Datum", formatDate(session.date)),
        line("Ort", session.location),
        line("Vorsitz", session.chair),
        line("Protokollführung", session.recorder),
        line("Anwesend gesamt", present),
        line("Feste Gremiummitglieder", session.fixedMembers),
        line("Davon nicht anwesend", session.absentFixed),
        line("Ersatzmitglieder", session.substituteMembers),
        line("Gäste", session.guests.replace(/\n/g, ", ") || "–"),
        heading("Sitzungseröffnung"),
        new Paragraph(
          `Der Betriebsratsvorsitzende eröffnet die Sitzung um ${session.start || "–"} Uhr.`,
        ),
        new Paragraph({
          children: [
            new TextRun({
              text:
                session.fixedMembers === 0
                  ? "Die Beschlussfähigkeit nach § 33 BetrVG kann noch nicht geprüft werden, da die Zahl der festen Gremiummitglieder nicht eingetragen ist."
                  : hasQuorum
                    ? "Es wird festgestellt, dass die Beschlussfähigkeit nach § 33 BetrVG gegeben ist."
                    : "Es wird festgestellt, dass die Beschlussfähigkeit nach § 33 BetrVG nicht gegeben ist.",
              bold: true,
            }),
          ],
        }),
        new Paragraph(
          session.invitationSentOnTime
            ? "Die Einladung mit Tagesordnung wurde den Mitgliedern rechtzeitig zugesandt."
            : "Die rechtzeitige Zusendung der Einladung mit Tagesordnung ist noch nicht bestätigt.",
        ),
        heading("Anwesenheitsnachweis", HeadingLevel.HEADING_2),
        new Paragraph(
          "Der Niederschrift ist gemäß § 34 Abs. 1 Satz 3 BetrVG eine Anwesenheitsliste beizufügen, in die sich jeder Teilnehmer eigenhändig einträgt. Mitglieder, die mittels Video- oder Telefonkonferenz teilnehmen, bestätigen ihre Teilnahme gemäß § 34 Abs. 1 Satz 4 BetrVG gegenüber dem Vorsitzenden in Textform; die Bestätigung wird der Niederschrift beigefügt.",
        ),
        heading(
          "I. Erklärung gegenüber dem/den Ersatzmitglied(ern)",
          HeadingLevel.HEADING_2,
        ),
        new Paragraph(
          substituteStatement(session.substituteMembers),
        ),
      ];

      if (session.lateArrivals.length) {
        children.push(heading("Später eingetroffene Mitglieder"));
        session.lateArrivals.forEach((entry) =>
          children.push(
            new Paragraph({
              text: `${entry.count} ${entry.count === 1 ? "Mitglied" : "Mitglieder"}${entry.time ? ` um ${entry.time} Uhr` : " – Uhrzeit noch offen"}`,
              bullet: { level: 0 },
            }),
          ),
        );
      }

      children.push(
        heading(
          "II. Besprechung und Genehmigung der Protokolle der letzten Sitzungen",
        ),
        line("Ja", session.previousMinutesVote.yes),
        line("Nein", session.previousMinutesVote.no),
        line("Nicht anwesend", session.previousMinutesVote.notPresent),
      );
      if (session.previousMinutesVote.yes > session.previousMinutesVote.no)
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: `Somit werden die Protokolle${session.previousMinutesReference.trim() ? ` vom ${session.previousMinutesReference.trim()}` : ""} angenommen.`,
                bold: true,
                color: "185C44",
              }),
            ],
          }),
        );

      session.agenda.forEach((item) => {
        children.push(heading(`TOP ${item.number} – ${item.title}`));
        if (item.confidential)
          children.push(new Paragraph({ children: [new TextRun({ text: CONFIDENTIAL_LABEL, bold: true, color: "7A4A00" })] }));
        if (item.description) {
          children.push(
            heading("Beschreibung / Grundlage", HeadingLevel.HEADING_2),
          );
          children.push(new Paragraph(item.description));
        }
        children.push(heading("Diskussion", HeadingLevel.HEADING_2));
        const noteParagraphs = richTextParagraphs(item.notes);
        if (noteParagraphs.length) children.push(...noteParagraphs);
        (item.dialogue || []).forEach((entry, index, entries) => {
          if (entry.topic?.trim() && (index === 0 || entry.topic.trim() !== (entries[index - 1].topic || "").trim())) {
            children.push(new Paragraph({
              text: entry.topic.trim(),
              heading: HeadingLevel.HEADING_3,
              keepNext: true,
              spacing: { before: 180, after: 90 },
            }));
          }
          children.push(
            new Paragraph({
              children: [
                new TextRun({ text: `${entry.speaker}: `, bold: true }),
                new TextRun({ text: `[${entry.kind}] `, italics: true }),
                new TextRun(entry.text),
              ],
              spacing: { after: 90 },
            }),
          );
        });
        if (!noteParagraphs.length && !(item.dialogue || []).length)
          children.push(new Paragraph("Keine Wortbeiträge festgehalten."));
        if (item.decision) {
          children.push(heading("Beschluss", HeadingLevel.HEADING_2));
          children.push(new Paragraph(item.decision));
        }
        if (item.vote) {
          children.push(heading("Abstimmung", HeadingLevel.HEADING_2));
          if (item.vote.wording)
            children.push(line("Abstimmungstext", item.vote.wording));
          children.push(
            line("Ja", item.vote.yes),
            line("Nein", item.vote.no),
            line("Enthaltungen", item.vote.abstain),
            line("Nicht anwesend", item.vote.notPresent),
            new Paragraph({
              children: [
                new TextRun({
                  text: `Ergebnis: ${item.vote.yes > item.vote.no ? "angenommen" : "nicht angenommen"}`,
                  bold: true,
                }),
              ],
            }),
          );
        }
      });

      if (noteTextLength(session.extraNotes)) {
        children.push(heading("Gespräche außerhalb der Tagesordnung"));
        children.push(...richTextParagraphs(session.extraNotes));
      }

      if (session.attachments.length) {
        children.push(
          new Paragraph({
            text: "Sitzungsanlagen",
            heading: HeadingLevel.HEADING_1,
            pageBreakBefore: true,
          }),
        );
        for (const attachment of session.attachments) {
          children.push(
            new Paragraph({
              children: [
                new TextRun({ text: attachment.name, bold: true }),
                new TextRun(
                  ` · ${attachment.type.split("/").pop()?.toUpperCase() || "DATEI"} · ${formatFileSize(attachment.size)}${attachment.includeInPrint === false ? " · nicht für den Ausdruck ausgewählt" : ""}`,
                ),
              ],
              spacing: { before: 150, after: 80 },
            }),
          );
          if (attachment.type.startsWith("image/")) {
            try {
              const response = await fetch(attachment.url, {
                credentials: "same-origin",
              });
              if (!response.ok) throw new Error("Bild nicht erreichbar");
              const bitmap = await createImageBitmap(await response.blob());
              const width = Math.min(560, bitmap.width);
              const height = Math.max(
                1,
                Math.round((bitmap.height / bitmap.width) * width),
              );
              const canvas = document.createElement("canvas");
              canvas.width = width;
              canvas.height = height;
              canvas.getContext("2d")?.drawImage(bitmap, 0, 0, width, height);
              bitmap.close();
              const pngBlob = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, "image/png"),
              );
              if (pngBlob)
                children.push(
                  new Paragraph({
                    children: [
                      new ImageRun({
                        data: new Uint8Array(await pngBlob.arrayBuffer()),
                        transformation: { width, height },
                        type: "png",
                      }),
                    ],
                    spacing: { after: 180 },
                  }),
                );
            } catch {
              children.push(
                new Paragraph({
                  children: [
                    new TextRun({
                      text: "Bild konnte nicht eingebettet werden; die Anlage bleibt im Protokoll gespeichert.",
                      italics: true,
                    }),
                  ],
                }),
              );
            }
          }
        }
      }

      children.push(
        new Paragraph({
          spacing: { before: 700 },
          text: "__________________________________                         __________________________________",
        }),
        new Paragraph(
          `Vorsitz: ${session.chair || "________________"}                                      Protokollführung: ${session.recorder || "________________"}`,
        ),
      );

      const wordDocument = new Document({
        sections: [
          {
            properties: {
              page: {
                margin: { top: 900, right: 850, bottom: 900, left: 850 },
              },
            },
            footers: {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({
                        text: `Sitzungsniederschrift · ${session.committee} · ${formatDate(session.date)} · `,
                        size: 16,
                        color: "76847F",
                      }),
                      new TextRun({
                        children: ["Seite ", PageNumber.CURRENT, " von ", PageNumber.TOTAL_PAGES],
                        size: 16,
                        color: "76847F",
                      }),
                    ],
                  }),
                ],
              }),
            },
            children,
          },
        ],
      });
      const blob = await Packer.toBlob(wordDocument);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `${session.isSpecialSession ? "Sondersitzung" : "Sitzungsprotokoll"}_${session.date}.docx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      setNotice("Bearbeitbare Word-Datei heruntergeladen");
    } catch {
      setNotice("Word-Datei konnte nicht erstellt werden");
    } finally {
      setExportingWord(false);
    }
  }
  async function printProtocol(html: string = protocolHtml) {
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(html);
    w.document.close();
    w.focus();
    const pdfAttachments = Array.from(
      w.document.querySelectorAll<HTMLElement>(
        ".protocolPdfAttachment:not(.excludeFromPrint)[data-pdf-url]",
      ),
    );
    if (pdfAttachments.length) {
      setNotice("PDF-Anlagen werden für den Ausdruck vorbereitet …");
      try {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.mjs",
          import.meta.url,
        ).toString();
        for (const attachment of pdfAttachments) {
          const viewer = attachment.querySelector<HTMLElement>(".pdfViewer");
          const url = attachment.dataset.pdfUrl;
          if (!viewer || !url) continue;
          try {
            const response = await fetch(url, { credentials: "same-origin" });
            if (!response.ok) throw new Error("PDF nicht erreichbar");
            const pdf = await pdfjs.getDocument({
              data: new Uint8Array(await response.arrayBuffer()),
            }).promise;
            viewer.replaceChildren();
            for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
              const page = await pdf.getPage(pageNumber);
              const viewport = page.getViewport({ scale: 1.45 });
              const canvas = w.document.createElement("canvas");
              canvas.className = "pdfPageCanvas";
              canvas.width = Math.ceil(viewport.width);
              canvas.height = Math.ceil(viewport.height);
              const context = canvas.getContext("2d");
              if (!context) continue;
              viewer.appendChild(canvas);
              await page.render({ canvasContext: context, viewport, canvas })
                .promise;
            }
          } catch {
            viewer.textContent =
              "Diese PDF-Anlage konnte nicht für den Ausdruck geladen werden.";
          }
        }
      } catch {
        pdfAttachments.forEach((attachment) => {
          const viewer = attachment.querySelector<HTMLElement>(".pdfViewer");
          if (viewer)
            viewer.textContent =
              "PDF-Anlagen konnten nicht für den Ausdruck vorbereitet werden.";
        });
      }
    }
    const images = Array.from(w.document.images);
    const imagesReady = Promise.all(
      images.map((image) =>
        image.complete
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              image.addEventListener("load", () => resolve(), { once: true });
              image.addEventListener("error", () => resolve(), { once: true });
            }),
      ),
    );
    await Promise.race([
      imagesReady,
      new Promise<void>((resolve) => setTimeout(resolve, 4000)),
    ]);
    setNotice("Druckansicht vorbereitet");
    setTimeout(() => w.print(), 150);
  }

  if (!authGateReady)
    return (
      <main className="lockShell">
        <section className="lockCard">
          <div className="brandMark">PP</div>
          <p className="eyebrow">ProtokollPilot · Betriebsrat</p>
          <h1>Zugang wird vorbereitet …</h1>
          <p className="muted">Die sichere Anmeldung wird geladen.</p>
        </section>
      </main>
    );

  if (appMode === "home" && sessionAuthenticated && profile)
    return (
      <main className="homeShell" inert={transitionBusy}>
        {transitionBusy && <div className="busyOverlay">Bitte warten – Änderungen werden gesichert …</div>}
        {autoSaveState === "fehler" && <div className="operationNotice" role="alert">{notice}<button onClick={downloadUnsaved}>Eingaben herunterladen</button></div>}
        <section className="homePanel" aria-labelledby="home-title">
          <div className="homeBrand">
            <div className="brandMark">PP</div>
            <div>
              <strong className="homeBrandName">ProtokollPilot</strong>
              <span className="homeBrandSubtitle">BETRIEBSRAT</span>
            </div>
          </div>
          <div className="homeIntro">
            <p className="eyebrow">Sitzungsprotokolle</p>
            <h1 id="home-title">Sitzung auswählen</h1>
            <p className="homeLead">Starte eine neue Sitzung oder öffne ein bereits gespeichertes Protokoll aus dem Archiv.</p>
          </div>
          <div className="homeChoices">
            <button
              type="button"
              className="homeChoice homeChoicePrimary"
              disabled={startingNewSession}
              onClick={startNewSession}
            >
              <span className="homeChoiceNumber" aria-hidden="true">01</span>
              <span>
                <strong>
                  {startingNewSession
                    ? "Neue Sitzung wird vorbereitet …"
                    : "Neue Sitzung starten"}
                </strong>
                <small>
                  Erst beim Start wird ein neuer Zwischenspeicher im Archiv
                  angelegt.
                </small>
              </span>
            </button>
            <button
              type="button"
              className="homeChoice"
              disabled={startingNewSession}
              onClick={openArchiveFromHome}
            >
              <span className="homeChoiceNumber" aria-hidden="true">02</span>
              <span>
                <strong>Archiv öffnen</strong>
                <small>
                  Gespeicherte Entwürfe und abgeschlossene Sitzungen ansehen.
                </small>
              </span>
            </button>
            <button
              type="button"
              className="homeChoice"
              disabled={startingNewSession}
              onClick={() => { setTab("wissen"); setAppMode("workspace"); }}
            >
              <span className="homeChoiceNumber" aria-hidden="true">03</span>
              <span>
                <strong>Wissensbestand</strong>
                <small>
                  Unterlagen für den KI-Agenten lokal einlesen und die Regeldatei pflegen.
                </small>
              </span>
            </button>
            <button
              type="button"
              className="homeChoice"
              disabled={startingNewSession}
              onClick={() => { setTab("agent"); setAppMode("workspace"); }}
            >
              <span className="homeChoiceNumber" aria-hidden="true">04</span>
              <span>
                <strong>KI-Agent</strong>
                <small>
                  Fragen an den Wissensbestand stellen – mit Quellenangabe, nur auf diesem Gerät.
                </small>
              </span>
            </button>
          </div>
        </section>
      </main>
    );

  if (!sessionAuthenticated)
    return (
      <main className="lockShell">
        <section className="lockCard reauthCard">
          <div className="brandMark">PP</div>
          <p className="eyebrow">Geschützter Zugang</p>
          <h1>Erneute Anmeldung erforderlich</h1>
          <p className="muted">
            Zum Schutz der vertraulichen Betriebsratsdaten musst du dich bei
            jedem neuen Öffnen der App erneut mit deinem sicheren Konto
            anmelden.
          </p>
          <button
            type="button"
            className="primary full"
            onClick={() => {
              void lockNow();
            }}
          >
            Jetzt sicher anmelden
          </button>
          <div className="privacyRow">
            <span>✓ Anmeldung je Browser-Sitzung</span>
            <span>✓ Kein Passwort in der App gespeichert</span>
          </div>
        </section>
      </main>
    );

  if (profile === undefined)
    return (
      <main className="lockShell">
        <section className="lockCard">
          <div className="brandMark">PP</div>
          <p className="eyebrow">ProtokollPilot · Betriebsrat</p>
          <h1>Konto wird geprüft …</h1>
          <p className="muted">
            Die geschützte Arbeitsumgebung wird vorbereitet.
          </p>
        </section>
      </main>
    );
  if (profile === null)
    return <Registration account={account} onSaved={setProfile} />;

  const current = session.agenda[active];
  const assistantChecks = [
    {
      label: "Beschlussfähigkeit bestätigt",
      hint: quorum.text,
      done: hasQuorum,
      problem: quorum.state === "fehlt",
      target: "attendance-data",
    },
    {
      label: "Einladung rechtzeitig",
      hint: session.invitationSentOnTime ? "Bestätigt" : "Noch zu bestätigen",
      done: session.invitationSentOnTime,
      target: "invitation-data",
    },
    {
      label: "Diskussion dokumentiert",
      hint:
        noteTextLength(current.notes) || (current.dialogue || []).length
          ? "Beiträge vorhanden"
          : "Noch keine Beiträge",
      done:
        noteTextLength(current.notes) > 0 ||
        (current.dialogue || []).length > 0,
      target: "discussion-step",
    },
    {
      label: "Beschlusswortlaut",
      hint: current.decision.trim() ? "Erfasst" : "Noch zu ergänzen",
      done: Boolean(current.decision.trim()),
      target: "decision-step",
    },
    {
      label: "Abstimmung",
      hint: current.vote ? "Erfasst" : "Noch offen",
      done: Boolean(current.vote),
      target: "vote-step",
    },
  ];
  const completedChecks = assistantChecks.filter((check) => check.done).length;
  const openClosingIssues = closingDialog
    ? closingIssues({
        quorumState: quorum.state,
        invitationSentOnTime: session.invitationSentOnTime,
        chair: session.chair,
        recorder: session.recorder,
        tops: session.agenda.map((item) => ({
          number: item.number,
          title: item.title,
          hasNotes: noteTextLength(item.notes) > 0 || (item.dialogue || []).length > 0,
          decision: item.decision,
          hasVote: Boolean(item.vote),
        })),
      })
    : [];
  const afterChecks = formalityChecks(session.formalities);
  const completedAfter = afterChecks.filter((check) => check.done).length;
  const setFormalities = (patch: Partial<Formalities>) =>
    update({ formalities: { ...session.formalities, ...patch } });
  const openFormalities = () => {
    setTab("daten");
    setTimeout(() => document.getElementById("formalities-data")?.scrollIntoView({ block: "start" }), 50);
  };

  return (
    <main inert={transitionBusy} aria-busy={transitionBusy} className={`appShell ${menuOpen ? "" : "menuClosed"}`}>
      <div className="operationNotice" role="status">{notice}{autoSaveState === "fehler" && <><button onClick={downloadUnsaved}>Eingaben herunterladen</button><button onClick={() => void openProtocol(session.id)}>Aktuellen Stand laden</button></>}</div>
      {removedTop && removedTop.sessionId === session.id && (
        <div className="undoBar" role="status">
          <span>TOP {removedTop.number}{removedTop.title.trim() ? ` – ${removedTop.title.trim()}` : ""} entfernt.</span>
          <button type="button" onClick={undoRemoveTop}>Rückgängig</button>
        </div>
      )}
      {transitionBusy && <div className="busyOverlay" role="status">Bitte warten – Änderungen werden gesichert …</div>}
      {pendingImport && <dialog ref={importDialog} className="importDialog" onCancel={() => setPendingImport(null)} aria-label="Tagesordnung importieren">
        <h2>{pendingImport.agenda.length} TOPs importieren</h2><p>Wie möchtest du die Tagesordnung übernehmen?</p>
        <button autoFocus onClick={() => void applyAgendaImport(false)}>An bestehende TOPs anhängen</button>
        <button onClick={() => void applyAgendaImport(true)}>Bisherige TOPs ersetzen</button>
        <button onClick={() => setPendingImport(null)}>Abbrechen</button>
      </dialog>}
      {menuOpen && (
        <aside className="sidebar">
          <div className="logo">
            <span>PP</span>
            <div>
              <strong>ProtokollPilot</strong>
              <small>{profile.committee}</small>
            </div>
            <button
              type="button"
              className="sidebarClose"
              aria-label="Hauptmenü schließen"
              title="Hauptmenü schließen"
              onClick={() => setMenuOpen(false)}
            >
              ×
            </button>
          </div>
          <nav>
            <button onClick={() => void navigate("home")}>
              <span className="navIcon">⌂</span>
              <span>Hauptseite</span>
            </button>
            {sessionReady && (
              <>
                <button
                  className={tab === "sitzung" ? "active" : ""}
                  onClick={() => setTab("sitzung")}
                >
                  <span className="navIcon">▤</span>
                  <span>Sitzung</span>
                </button>
                <button
                  className={tab === "daten" ? "active" : ""}
                  onClick={() => setTab("daten")}
                >
                  <span className="navIcon">◫</span>
                  <span>Sitzungsdaten</span>
                </button>
                <button
                  className={tab === "protokoll" ? "active" : ""}
                  onClick={() => setTab("protokoll")}
                >
                  <span className="navIcon">▧</span>
                  <span>Protokoll</span>
                </button>
              </>
            )}
            <button
              className={tab === "archiv" ? "active" : ""}
              onClick={() => void navigate("archiv")}
            >
              <span className="navIcon">▣</span>
              <span>Archiv</span>
            </button>
            <button
              className={tab === "beschluesse" ? "active" : ""}
              onClick={() => void navigate("beschluesse")}
            >
              <span className="navIcon">☰</span>
              <span>Beschlüsse</span>
            </button>
            <button
              className={tab === "wissen" ? "active" : ""}
              onClick={() => setTab("wissen")}
            >
              <span className="navIcon">▥</span>
              <span>Wissensbestand</span>
            </button>
            <button
              className={tab === "agent" ? "active" : ""}
              onClick={() => setTab("agent")}
            >
              <span className="navIcon">✦</span>
              <span>KI-Agent</span>
            </button>
            <button
              className={tab === "schutz" ? "active" : ""}
              onClick={() => setTab("schutz")}
            >
              <span className="navIcon">◇</span>
              <span>Datenschutz</span>
            </button>
          </nav>
          <div className="securityBadge">
            <b>● Konto geschützt</b>
            <span>
              {profile.firstName} {profile.lastName}
              <br />
              {notice}
            </span>
          </div>
          <button
            type="button"
            className="lockButton"
            onClick={() => void lockNow()}
          >
            ↗ Sperren
          </button>
        </aside>
      )}
      <section className="workspace">
        <header>
          <div className="headerTitleGroup">
            {!menuOpen && (
              <button
                type="button"
                className="menuOpenButton"
                onClick={() => setMenuOpen(true)}
              >
                ☰ Menü öffnen
              </button>
            )}
            <div>
              <p className="eyebrow">
                {sessionReady
                  ? `${session.status} · ${session.date.split("-").reverse().join(".")}`
                  : "Persönlicher Arbeitsbereich"}
              </p>
              <h1>
                {tab === "sitzung"
                  ? "Sitzung dokumentieren"
                  : tab === "daten"
                    ? "Sitzungsdaten"
                    : tab === "protokoll"
                      ? "Sitzungsprotokoll"
                      : tab === "archiv"
                        ? "Protokollarchiv"
                        : tab === "beschluesse"
                          ? "Beschlussregister"
                        : tab === "wissen"
                          ? "Wissensbestand"
                          : tab === "agent"
                            ? "KI-Agent"
                            : "Datenschutz & Sicherheit"}
              </h1>
            </div>
          </div>
          <div className="headerActions">
            {sessionReady && (
              <span
                className={`autosaveStatus autosave-${autoSaveState}`}
                role="status"
                aria-live="polite"
              >
                {autoSaveState === "speichert"
                  ? "Automatische Sicherung …"
                  : autoSaveState === "fehler"
                    ? "Speicherfehler – neuer Versuch läuft"
                    : autoSaveState === "pausiert"
                      ? "Automatische Sicherung wartet auf Bearbeitung"
                      : lastAutoSavedAt
                        ? `Automatisch gespeichert um ${lastAutoSavedAt.toLocaleTimeString("de-DE")}`
                        : "Automatische Sicherung aktiv"}
              </span>
            )}
            {tab !== "sitzung" && (
              <button
                className="secondary"
                onClick={() =>
                  sessionReady ? setTab("sitzung") : setAppMode("home")
                }
              >
                × Fenster schließen
              </button>
            )}
            {tab === "sitzung" && (
              <button
                className="secondary"
                aria-expanded={agendaOpen}
                onClick={() => setAgendaOpen((open) => !open)}
              >
                {agendaOpen ? "Tagesordnung ausblenden" : "Tagesordnung einblenden"}
              </button>
            )}
            {tab !== "sitzung" && (
              <button
                type="button"
                className="secondary newSessionButton"
                disabled={startingNewSession}
                onClick={startNewSession}
              >
                {startingNewSession ? "Wird vorbereitet …" : "Neue Sitzung"}
              </button>
            )}
            {tab === "sitzung" && (
              <details className="moreMenu">
                <summary className="secondary">Weitere</summary>
                <div className="moreMenuList" onClick={(event) => { const menu = event.currentTarget.closest("details"); if (menu && (event.target as HTMLElement).closest("button")) menu.open = false; }}>
                  <button
                    type="button"
                    className="newSessionButton"
                    disabled={startingNewSession}
                    onClick={startNewSession}
                  >
                    {startingNewSession ? "Wird vorbereitet …" : "Neue Sitzung"}
                  </button>
                  <label className="upload">
                    Tagesordnung hochladen
                    <input
                      type="file"
                      accept=".pdf,.docx,.txt,.md"
                      onChange={(e) =>
                        e.target.files?.[0] && importAgenda(e.target.files[0])
                      }
                    />
                  </label>
                  <button type="button" onClick={() => saveProtocol(session)}>
                    Zwischenspeichern
                  </button>
                </div>
              </details>
            )}
            {tab === "sitzung" && (
              <button
                className="primary"
                disabled={completingSession}
                onClick={() => setClosingDialog({ end: session.end || berlinTime() })}
              >
                {completingSession
                  ? "Sitzung wird abgeschlossen …"
                  : "Sitzung abschließen"}
              </button>
            )}
          </div>
        </header>
        {(tab === "sitzung" || tab === "daten") && (
          <div
            className={
              tab === "daten"
                ? "sessionDataPage"
                : `meetingGrid ${agendaOpen ? "" : "agendaClosed"} ${assistantOpen ? "" : "assistantClosed"}`
            }
          >
            {tab === "sitzung" && (
              <>
                {agendaOpen && (
                  <section className="agendaPanel">
                    <div className="panelTitle">
                      <span>Tagesordnung</span>
                      <div className="panelTitleActions">
                        <button onClick={addTop} title="TOP hinzufügen">
                          ＋
                        </button>
                        <button
                          onClick={() => setAgendaOpen(false)}
                          title="Tagesordnung schließen"
                          aria-label="Tagesordnung schließen"
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    <div className="agendaList">
                      {session.agenda.map((a, i) => (
                        <button
                          key={a.id}
                          className={i === active ? "top active" : "top"}
                          onClick={() => setActive(i)}
                        >
                          <span>{a.number.padStart(2, "0")}</span>
                          <div>
                            <b>{a.title}</b>
                            {a.confidential && <span className="confidentialTag">vertraulich</span>}
                            <small>
                              {a.vote
                                ? "Abstimmung erfasst"
                                : a.notes || (a.dialogue || []).length
                                  ? "Notizen vorhanden"
                                  : "Noch offen"}
                            </small>
                          </div>
                        </button>
                      ))}
                    </div>
                    <button className="addTop" onClick={addTop}>
                      ＋ Tagesordnungspunkt
                    </button>
                  </section>
                )}
                <section className="editorPanel">
                  <div className="topHeader">
                    <span>TOP {current.number}</span>
                    <input
                      aria-label="Titel des Tagesordnungspunkts"
                      value={current.title}
                      onChange={(e) => updateTop({ title: e.target.value })}
                    />
                  </div>
                  <label className={`confidentialToggle ${current.confidential ? "on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={current.confidential === true}
                      onChange={(e) => updateTop({ confidential: e.target.checked || undefined })}
                    />
                    <span>
                      <b>Vertraulich nach § 79 BetrVG</b>
                      <small>Für Angaben, die der Arbeitgeber ausdrücklich als Betriebs- oder Geschäftsgeheimnis bezeichnet hat. Wird im Protokoll markiert; vor Druck, Word-Export und Auszug erscheint eine Warnung.</small>
                    </span>
                  </label>
                  <div className="topDescription" id="description-step">
                    <button
                      type="button"
                      className="descriptionToggle"
                      onClick={() => setDescriptionOpen((open) => !open)}
                    >
                      <span>Beschreibung aus der Tagesordnung</span>
                      <strong>{descriptionOpen ? "⌃" : "⌄"}</strong>
                    </button>
                    {descriptionOpen && (
                      <textarea
                        value={current.description || ""}
                        onChange={(e) =>
                          updateTop({ description: e.target.value })
                        }
                        placeholder="Die Beschreibung aus der hochgeladenen Tagesordnung erscheint hier vollständig."
                      />
                    )}
                  </div>
                  <div id="discussion-step">
                    <div className="unifiedNotesHeader">
                      <div>
                        <h3>Notizen und Wortbeiträge</h3>
                      </div>
                      <div className="unifiedNotesActions">
                        <span>
                          {(current.dialogue || []).length} Dialogbeiträge
                        </span>
                        <button
                          type="button"
                          className="dialoguePanelToggle"
                          aria-expanded={dialoguePanelOpen}
                          aria-controls="dialogue-capture-panel"
                          onClick={toggleDialoguePanel}
                        >
                          {dialoguePanelOpen ? "Schnellen Dialog ausblenden" : "Schnellen Dialog einblenden"}
                        </button>
                      </div>
                    </div>
                    <RichTextNotesEditor
                      itemId={current.id}
                      value={current.notes}
                      onChange={(notes) => updateTop({ notes })}
                      onAutoDialogue={(speaker, text) => {
                        const knownPerson = session.dialoguePersons.find(
                          (person) =>
                            person.toLocaleLowerCase() ===
                            speaker.toLocaleLowerCase(),
                        );
                        const selectedSpeaker = knownPerson || speaker;
                        if (!knownPerson)
                          update({
                            dialoguePersons: [
                              ...session.dialoguePersons,
                              selectedSpeaker,
                            ].slice(0, 50),
                          });
                        updateTop({
                          dialogue: [
                            ...(current.dialogue || []),
                            {
                              id: makeId(),
                              speaker: selectedSpeaker,
                              topic: (current.dialogueTopic || "").trim(),
                              kind: "Wortbeitrag",
                              text,
                            },
                          ],
                        });
                        setNotice(
                          `Dialogbeitrag von ${selectedSpeaker} übernommen`,
                        );
                      }}
                    />
                    {dialoguePanelOpen && (
                      <div id="dialogue-capture-panel">
                        <DialogueCapture
                          itemId={current.id}
                          people={session.dialoguePersons}
                          entries={current.dialogue || []}
                          topic={current.dialogueTopic || ""}
                          onTopicChange={(dialogueTopic) => updateTop({ dialogueTopic })}
                          onPeopleChange={(dialoguePersons) =>
                            update({ dialoguePersons })
                          }
                          onChange={(dialogue) => updateTop({ dialogue })}
                        />
                      </div>
                    )}
                  </div>
                  <label className="fieldLabel" id="decision-step">
                    Beschlusswortlaut
                    <textarea
                      value={current.decision}
                      onChange={(e) => updateTop({ decision: e.target.value })}
                      placeholder="Exakten Wortlaut des Beschlusses eintragen …"
                    />
                  </label>
                  <div className="topActions" id="vote-step">
                    <button type="button" className="secondary" onClick={() => setShowVote(true)}>
                      Abstimmung erfassen
                    </button>
                    <button type="button" className="secondary" onClick={appendTaskTemplate}>
                      Aufgabe
                    </button>
                    <button
                      type="button"
                      className="linkButton"
                      onClick={() => {
                        setShowHandwriting(true);
                        setOcrStatus("Foto auswählen");
                      }}
                    >
                      Papiernotizen einlesen
                    </button>
                    <span className="topActionsSpacer" />
                    <button
                      type="button"
                      className="linkButton dangerLink"
                      onClick={() => removeTop(active)}
                    >
                      TOP entfernen
                    </button>
                  </div>
                  <p className="editorCount">
                    {noteTextLength(current.notes) +
                      dialogueTextLength(current.dialogue)}{" "}
                    Zeichen in diesem TOP
                  </p>
                  <section className="attachmentPanel" id="attachments-step">
                    <div className="attachmentHead">
                      <div>
                        <h3>Sitzungsanlagen</h3>
                        <small>
                          Diese Unterlagen gelten für das gesamte Protokoll und
                          sind keinem einzelnen TOP zugeordnet.
                        </small>
                      </div>
                      <label
                        className={`upload attachmentUpload ${uploadingAttachment ? "disabled" : ""}`}
                      >
                        {uploadingAttachment
                          ? "Wird gespeichert …"
                          : "＋ Anlagen hinzufügen"}
                        <input
                          type="file"
                          multiple
                          disabled={uploadingAttachment}
                          accept="image/jpeg,image/png,image/webp,image/gif,.pdf,.doc,.docx,.xls,.xlsx,.txt,.rtf"
                          onChange={(event) => {
                            if (event.target.files)
                              uploadAttachments(event.target.files);
                            event.target.value = "";
                          }}
                        />
                      </label>
                    </div>
                    {session.attachments.length === 0 ? (
                      <div className="attachmentEmpty">
                        Noch keine Anlagen für diese Sitzung hinzugefügt.
                      </div>
                    ) : (
                      <div className="attachmentList">
                        {session.attachments.map((attachment) => (
                          <article
                            className="attachmentItem"
                            key={attachment.id}
                          >
                            {attachment.type.startsWith("image/") ? (
                              <img src={attachment.url} alt="" />
                            ) : (
                              <span className="attachmentIcon">
                                {attachment.type === "application/pdf"
                                  ? "PDF"
                                  : "DOC"}
                              </span>
                            )}
                            <div>
                              <strong>{attachment.name}</strong>
                              <small>
                                {attachment.type
                                  .split("/")
                                  .pop()
                                  ?.toUpperCase()}{" "}
                                · {formatFileSize(attachment.size)}
                              </small>
                              <label className="attachmentPrintToggle">
                                <input
                                  type="checkbox"
                                  checked={attachment.includeInPrint !== false}
                                  onChange={(event) =>
                                    setAttachmentPrintSelection(
                                      attachment.id,
                                      event.target.checked,
                                    )
                                  }
                                />
                                Mit dem Protokoll ausdrucken
                              </label>
                            </div>
                            <a
                              className="secondary"
                              href={attachment.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Öffnen
                            </a>
                            <button
                              type="button"
                              className="attachmentDelete"
                              onClick={() => removeAttachment(attachment)}
                              aria-label={`${attachment.name} entfernen`}
                              title="Anlage entfernen"
                            >
                              ×
                            </button>
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                  <section className="extraNotesPanel">
                    <button
                      type="button"
                      className="extraNotesToggle"
                      aria-expanded={extraNotesOpen}
                      aria-controls="extra-notes-content"
                      onClick={() => setExtraNotesOpen((open) => !open)}
                    >
                      <span>
                        <small>Gesamte Sitzung, außerhalb der TOPs</small>
                        <strong>Gespräche außerhalb der Tagesordnung</strong>
                      </span>
                      <span className="extraNotesToggleMeta">
                        {noteTextLength(session.extraNotes)} Zeichen ·
                        {extraNotesOpen ? " Schließen" : " Öffnen"}
                      </span>
                    </button>
                    {extraNotesOpen && (
                      <div
                        id="extra-notes-content"
                        className="extraNotesContent"
                      >
                        <RichTextNotesEditor
                          itemId={`extra-${session.id}`}
                          value={session.extraNotes}
                          label="Zusätzliche Gesprächsnotiz"
                          placeholder="Gespräche, Hinweise und Themen festhalten, die außerhalb der Tagesordnung besprochen wurden …"
                          compact
                          onChange={(extraNotes) => update({ extraNotes })}
                        />
                        <small className="extraNotesPrintHint">
                          Dieser Abschnitt wird automatisch in die
                          Protokollniederschrift und den PDF-Ausdruck
                          übernommen.
                        </small>
                      </div>
                    )}
                  </section>
                </section>
                {assistantOpen ? (
                  <aside className="assistantPanel">
                    <div className="assistantHead">
                      <div>
                                                <h2>Sitzungsassistent</h2>
                      </div>
                      <button
                        type="button"
                        title="Prüfleiste schließen"
                        aria-label="Prüfleiste schließen"
                        onClick={() => setAssistantOpen(false)}
                      >
                        »
                      </button>
                    </div>
                    <div className="assistantProgress">
                      <span>
                        {completedChecks} von {assistantChecks.length} Angaben
                        vollständig
                      </span>
                      <i>
                        <b
                          style={{
                            width: `${(completedChecks / assistantChecks.length) * 100}%`,
                          }}
                        />
                      </i>
                    </div>
                    <div className="assistantChecks">
                      {assistantChecks.map((check) => (
                        <button
                          type="button"
                          key={check.label}
                          className={check.done ? "done" : "problem" in check && check.problem ? "warning" : "open"}
                          onClick={() => {
                            if (
                              check.target === "attendance-data" ||
                              check.target === "invitation-data"
                            )
                              setTab("daten");
                            else if (check.target === "vote-step")
                              setShowVote(true);
                            else focusMeetingSection(check.target);
                          }}
                        >
                          <span aria-hidden="true">{check.done ? "✓" : "problem" in check && check.problem ? "!" : ""}</span>
                          <div>
                            <b>{check.label}</b>
                            <small>{check.hint}</small>
                          </div>
                          <strong aria-hidden="true">›</strong>
                        </button>
                      ))}
                    </div>
                    <div className="assistantAfter" aria-label="Nach der Sitzung">
                      <h3>Nach der Sitzung · § 34 BetrVG</h3>
                      <span>
                        {completedAfter} von {afterChecks.length} Punkten erledigt
                      </span>
                    </div>
                    <div className="assistantChecks">
                      {afterChecks.map((check) => (
                        <button
                          type="button"
                          key={check.key}
                          className={check.done ? "done" : "open"}
                          onClick={openFormalities}
                        >
                          <span aria-hidden="true">{check.done ? "✓" : ""}</span>
                          <div>
                            <b>{check.label}</b>
                            <small>{check.hint}</small>
                          </div>
                          <strong>›</strong>
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="assistantPseudonym"
                      onClick={openPseudonymDialog}
                    >
                      Namen pseudonymisieren …
                    </button>
                    <button
                      type="button"
                      className="assistantClose"
                      onClick={() => setAssistantOpen(false)}
                    >
                      Prüfleiste schließen
                    </button>
                    <p className="assistantPrivacy">◇ Keine Datenweitergabe</p>
                  </aside>
                ) : (
                  <button
                    type="button"
                    className="assistantOpenButton"
                    onClick={() => setAssistantOpen(true)}
                  >
                    ‹ Assistent öffnen
                  </button>
                )}
              </>
            )}
            {tab === "daten" && (
              <aside className="detailsPanel standaloneDetails">
                <div className="sessionDataTitle">
                  <div>
                    <p className="eyebrow">Sitzung vorbereiten</p>
                    <h2>Sitzungsdaten</h2>
                  </div>
                  <button
                    className="secondary"
                    onClick={() => setTab("sitzung")}
                  >
                    × Schließen und zu den Notizen
                  </button>
                </div>
                <label className="specialSessionToggle">
                  <input
                    type="checkbox"
                    checked={session.isSpecialSession}
                    onChange={(e) =>
                      update({ isSpecialSession: e.target.checked })
                    }
                  />
                  <span>
                    <strong>Sondersitzung</strong>
                    <small>In der Protokollüberschrift kennzeichnen</small>
                  </span>
                </label>
                <label
                  className="specialSessionToggle invitationToggle"
                  id="invitation-data"
                >
                  <input
                    type="checkbox"
                    checked={session.invitationSentOnTime}
                    onChange={(e) =>
                      update({ invitationSentOnTime: e.target.checked })
                    }
                  />
                  <span>
                    <strong>Einladung rechtzeitig zugesandt</strong>
                    <small>Wird vom Sitzungsassistenten geprüft</small>
                  </span>
                </label>
                {(
                  [
                    ["committee", "Gremium"],
                    ["company", "Unternehmen"],
                    ["date", "Datum"],
                    ["start", "Beginn"],
                    ["end", "Ende"],
                    ["location", "Ort"],
                    ["chair", "Vorsitz"],
                    ["recorder", "Protokollführung"],
                  ] as const
                ).map(([k, l]) => (
                  <label key={k}>
                    {l}
                    <input
                      type={
                        k === "date"
                          ? "date"
                          : k === "start" || k === "end"
                            ? "time"
                            : "text"
                      }
                      value={session[k]}
                      onChange={(e) => update({ [k]: e.target.value })}
                    />
                  </label>
                ))}
                <div className="attendanceSection" id="attendance-data">
                  <h2>Anwesenheit</h2>
                  <p className="attendanceHint">Nur Zahlen eintragen</p>
                  <div className="attendanceGrid">
                    <label>
                      Feste Gremiummitglieder
                      <input
                        type="number"
                        min="0"
                        inputMode="numeric"
                        value={session.fixedMembers}
                        onChange={(e) => {
                          const fixedMembers = Math.max(
                            0,
                            Number(e.target.value),
                          );
                          update({
                            fixedMembers,
                            absentFixed: Math.min(
                              session.absentFixed,
                              fixedMembers,
                            ),
                          });
                        }}
                      />
                    </label>
                    <label>
                      Davon nicht anwesend
                      <input
                        type="number"
                        min="0"
                        max={session.fixedMembers}
                        inputMode="numeric"
                        value={session.absentFixed}
                        onChange={(e) =>
                          update({
                            absentFixed: Math.min(
                              session.fixedMembers,
                              Math.max(0, Number(e.target.value)),
                            ),
                          })
                        }
                      />
                    </label>
                    <label>
                      Ersatzmitglieder
                      <input
                        type="number"
                        min="0"
                        inputMode="numeric"
                        value={session.substituteMembers}
                        onChange={(e) =>
                          update({
                            substituteMembers: Math.max(
                              0,
                              Number(e.target.value),
                            ),
                          })
                        }
                      />
                    </label>
                  </div>
                  <div className="attendanceTotal">
                    <span>Anwesend gesamt</span>
                    <strong>{present}</strong>
                  </div>
                  <p className={`quorumStatus quorum-${quorum.state}`} role="status">
                    <b>§ 33 Abs. 2 BetrVG</b>
                    {quorum.text}
                    {quorum.tooManySubstitutes && (
                      <small>
                        Mehr Ersatzmitglieder als fehlende Mitglieder eingetragen – bitte prüfen. Gezählt werden höchstens so viele, wie Mitglieder fehlen.
                      </small>
                    )}
                  </p>
                </div>
                <div className="lateArrivalSection">
                  <div className="lateArrivalHead">
                    <div>
                      <h2>Später eingetroffen</h2>
                      <p>Mitgliederzahl und Eintreffzeit</p>
                    </div>
                    <button type="button" onClick={addLateArrival}>
                      ＋ Eintrag
                    </button>
                  </div>
                  {session.lateArrivals.length === 0 ? (
                    <p className="lateArrivalEmpty">Noch keine Einträge</p>
                  ) : (
                    <div className="lateArrivalList">
                      {session.lateArrivals.map((entry) => (
                        <div className="lateArrivalRow" key={entry.id}>
                          <label>
                            Anzahl
                            <input
                              type="number"
                              min="1"
                              inputMode="numeric"
                              value={entry.count}
                              onChange={(e) =>
                                updateLateArrival(entry.id, {
                                  count: Math.max(1, Number(e.target.value)),
                                })
                              }
                            />
                          </label>
                          <label>
                            Uhrzeit
                            <input
                              type="time"
                              value={entry.time}
                              onChange={(e) =>
                                updateLateArrival(entry.id, {
                                  time: e.target.value,
                                })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="removeArrival"
                            title="Eintrag entfernen"
                            aria-label="Eintrag zum späteren Eintreffen entfernen"
                            onClick={() => removeLateArrival(entry.id)}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="minutesVoteSection">
                  <h2>Letzte Protokolle</h2>
                  <p className="attendanceHint">Besprechung und Genehmigung</p>
                  <label>
                    Datum/Bezeichnung der Protokolle
                    <input
                      type="text"
                      value={session.previousMinutesReference}
                      placeholder="z. B. 12.08.2026"
                      onChange={(e) =>
                        update({ previousMinutesReference: e.target.value })
                      }
                    />
                  </label>
                  <div className="minutesVoteGrid">
                    {(
                      [
                        ["yes", "Ja"],
                        ["no", "Nein"],
                        ["notPresent", "Nicht anwesend"],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          min="0"
                          inputMode="numeric"
                          value={session.previousMinutesVote[key]}
                          onChange={(e) =>
                            update({
                              previousMinutesVote: {
                                ...session.previousMinutesVote,
                                [key]: Math.max(0, Number(e.target.value)),
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <p
                    className={`minutesVoteResult ${
                      session.previousMinutesVote.yes >
                      session.previousMinutesVote.no
                        ? "accepted"
                        : ""
                    }`}
                  >
                    {session.previousMinutesVote.yes >
                    session.previousMinutesVote.no
                      ? "Mehrheitlich angenommen – der Annahmetext erscheint im Protokoll."
                      : "Noch keine Mehrheit der Ja-Stimmen."}
                  </p>
                </div>
                <label>
                  Gäste
                  <textarea
                    value={session.guests}
                    onChange={(e) => update({ guests: e.target.value })}
                  />
                </label>
                <fieldset className="formalitiesSection" id="formalities-data">
                  <legend>Nach der Sitzung (§ 34 BetrVG)</legend>
                  <p className="attendanceHint">
                    Nur abhaken, was erledigt ist. Es werden keine Namen gespeichert.
                  </p>
                  {(
                    [
                      ["signedChair", "Niederschrift vom Vorsitz unterschrieben"],
                      ["signedMember", "Niederschrift von einem weiteren Mitglied unterschrieben"],
                      ["attendanceList", "Eigenhändig ausgefüllte Anwesenheitsliste beigefügt"],
                      ["remoteParticipants", "Jemand hat per Video oder Telefon teilgenommen"],
                    ] as const
                  ).map(([key, label]) => (
                    <label className="formalityToggle" key={key}>
                      <input
                        type="checkbox"
                        checked={session.formalities[key]}
                        onChange={(e) => setFormalities({ [key]: e.target.checked })}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  {session.formalities.remoteParticipants && (
                    <label className="formalityToggle formalityIndented">
                      <input
                        type="checkbox"
                        checked={session.formalities.remoteConfirmations}
                        onChange={(e) => setFormalities({ remoteConfirmations: e.target.checked })}
                      />
                      <span>Teilnahmebestätigungen in Textform beigefügt</span>
                    </label>
                  )}
                  <label className="formalityToggle">
                    <input
                      type="checkbox"
                      checked={session.formalities.externalParticipants}
                      onChange={(e) => setFormalities({ externalParticipants: e.target.checked })}
                    />
                    <span>Arbeitgeber oder Gewerkschaftsbeauftragte haben teilgenommen</span>
                  </label>
                  {session.formalities.externalParticipants && (
                    <label className="formalityToggle formalityIndented">
                      <input
                        type="checkbox"
                        checked={session.formalities.extractHandedOver}
                        onChange={(e) => setFormalities({ extractHandedOver: e.target.checked })}
                      />
                      <span>Abschrift des entsprechenden Teils ausgehändigt</span>
                    </label>
                  )}
                  <label>
                    Einwendungen gegen die Niederschrift
                    <select
                      value={session.formalities.objections}
                      onChange={(e) => setFormalities({ objections: e.target.value as Formalities["objections"] })}
                    >
                      <option value="offen">Noch offen</option>
                      <option value="keine">Keine Einwendungen erhoben</option>
                      <option value="beigefuegt">Schriftlich erhoben und beigefügt</option>
                    </select>
                  </label>
                </fieldset>
              </aside>
            )}
          </div>
        )}
        {tab === "protokoll" && (
          <div className="protocolWrap">
            <div className="protocolToolbar">
              <div>
                <span
                  className={`status ${session.status === "Abgeschlossen" ? "done" : ""}`}
                >
                  {session.status}
                </span>
                <p>
                  Automatisch aus Tagesordnung, Beschreibungen, Notizen und
                  Abstimmungen erstellt.
                </p>
              </div>
              <div>
                <button className="secondary" onClick={() => setTab("sitzung")}>
                  Weiter bearbeiten
                </button>
                <button
                  className="secondary"
                  onClick={() => saveProtocol(session)}
                >
                  Speichern
                </button>
                <button
                  className="secondary"
                  disabled={exportingWord}
                  onClick={downloadWordProtocol}
                >
                  {exportingWord
                    ? "Word-Datei wird erstellt …"
                    : "↓ Word-Datei (.docx)"}
                </button>
                <button
                  className="secondary"
                  onClick={() =>
                    setExtractDialog({
                      recipient: "arbeitgeber",
                      topIds: [],
                      discussion: false,
                    })
                  }
                >
                  Auszug (§ 34 Abs. 2)
                </button>
                <button className="primary" onClick={() => { const text = confidentialWarning(session.agenda, "Der Ausdruck"); if (!text || window.confirm(text)) void printProtocol(); }}>
                  Als PDF speichern / drucken
                </button>
              </div>
            </div>
            <article
              className="paper"
              dangerouslySetInnerHTML={{
                __html:
                  protocolHtml.match(/<body>([\s\S]*)<\/body>/)?.[1] || "",
              }}
            />
          </div>
        )}
        {tab === "archiv" && (
          <div className="archivePage">
            <div className="archiveIntro">
              <div>
                <p className="eyebrow">Persönliches Archiv</p>
                <h2>Alle Sitzungen auf einen Blick</h2>
                <p>
                  Gespeicherte Entwürfe und abgeschlossene Protokolle liegen
                  verschlüsselt nur in diesem Browser.
                </p>
              </div>
              <button
                className="primary"
                disabled={startingNewSession}
                onClick={startNewSession}
              >
                {startingNewSession ? "Wird vorbereitet …" : "＋ Neue Sitzung"}
              </button>
            </div>
            <div className="archiveFilters" aria-label="Archivbereich">
              <button aria-pressed={archiveQuery.trash === "0"} onClick={()=>{const query={...archiveQuery,trash:"0"};setArchiveQuery(query);void loadArchives(1,{...query,page:1});}}>Gespeicherte Protokolle</button>
              <button aria-pressed={archiveQuery.trash === "1"} onClick={()=>{const query={...archiveQuery,trash:"1"};setArchiveQuery(query);void loadArchives(1,{...query,page:1});}}>Papierkorb</button>
            </div>
            {archiveQuery.trash === "1" && <p>Gelöschte Protokolle bleiben hier mit Anlagen und früheren Versionen erhalten, bis du sie wiederherstellst oder endgültig löschst. Bereits früher endgültig gelöschte Protokolle können nicht wiederhergestellt werden.</p>}
            <form className="archiveFilters" onSubmit={event=>{event.preventDefault();void loadArchives(1,{...archiveQuery,page:1});}}>
              <label>Suche<input value={archiveQuery.q} onChange={event=>setArchiveQuery({...archiveQuery,q:event.target.value})} placeholder="Gremium oder Protokollinhalt" /></label>
              <label>Von<input type="date" value={archiveQuery.from} onChange={event=>setArchiveQuery({...archiveQuery,from:event.target.value})} /></label>
              <label>Bis<input type="date" value={archiveQuery.to} onChange={event=>setArchiveQuery({...archiveQuery,to:event.target.value})} /></label>
              <button type="submit">Suchen</button>
            </form>
            {archiveError && <p role="alert">{archiveError} <button onClick={()=>void loadArchives()}>Erneut laden</button></p>}
            {archiveLoading && <p role="status">Archiv wird geladen …</p>}
            {pendingDeletions.map(item=><p key={item.id}>Protokoll gelöscht; Anlagenbereinigung noch offen. <button onClick={()=>void performDelete(item.id,true)}>Bereinigung wiederholen</button></p>)}
            <nav className="archivePagination" aria-label="Archivseiten"><button disabled={archiveLoading || archivePage<=1} onClick={()=>void loadArchives(archivePage-1)}>Zurück</button><span>Seite {archivePage} von {Math.max(1,Math.ceil(archiveTotal/50))} · {archiveTotal} Protokolle</span><button disabled={archiveLoading || archivePage*50>=archiveTotal} onClick={()=>void loadArchives(archivePage+1)}>Weiter</button></nav>
            <div className="archiveList">
              {archiveLoading || archiveError ? null : archives.length === 0 ? (
                <div className="emptyState">
                  <b>Keine passenden Protokolle gefunden</b>
                  <p>
                    Schließe eine Sitzung ab oder speichere einen Entwurf
                    zwischen.
                  </p>
                </div>
              ) : (
                archives.map((row) => archiveSelection.current.trash === "1" ? (
                  <div className="archiveItem" key={row.id}>
                    <div className="archiveRow"><div><b>Sitzung vom {row.sessionDate.split("-").reverse().join(".")}</b><small>{row.committee} · {row.status}</small></div></div>
                    <button className="archiveVersionsButton" onClick={()=>void restoreDeletedProtocol(row.id)}>Wiederherstellen</button>
                    <button className="archiveDelete" onClick={()=>void purgeProtocol(row.id)}>Endgültig löschen</button>
                  </div>
                ) : (
                  <div className="archiveItem" key={row.id}>
                    <button
                      className="archiveRow"
                      onClick={() => void openProtocol(row.id)}
                    >
                      <span
                        className={`status ${row.status === "Abgeschlossen" ? "done" : ""}`}
                      >
                        {row.status}
                      </span>
                      <div>
                        <b>
                          Sitzung vom{" "}
                          {row.sessionDate.split("-").reverse().join(".")}
                        </b>
                        <small>{row.committee}</small>
                      </div>
                      <time>
                        Zuletzt gespeichert:{" "}
                        {new Date(row.updatedAt).toLocaleString("de-DE")}
                      </time>
                      <strong>Öffnen →</strong>
                    </button>
                    <button
                      type="button"
                      className="archiveVersionsButton"
                      onClick={() => loadRecoveryVersions(row.id)}
                      aria-expanded={openRecoveryId === row.id}
                    >
                      Frühere Versionen
                    </button>
                    <button
                      type="button"
                      className="archiveDelete"
                      onClick={() => deleteProtocol(row.id, row.sessionDate)}
                      aria-label={`Protokoll vom ${row.sessionDate} löschen`}
                      title="In den Papierkorb verschieben"
                    >
                      <span>⌫</span>
                      Löschen
                    </button>
                    {openRecoveryId === row.id && (
                      <div className="recoveryPanel">
                        <div className="recoveryPanelHead">
                          <b>Frühere Zwischenstände</b>
                          <span>Bis zu 120 Versionen</span>
                        </div>
                        {loadingRecoveryId === row.id ? (
                          <p>Versionen werden geladen …</p>
                        ) : (recoveryVersions[row.id] || []).length === 0 ? (
                          <p>
                            Noch keine Recovery-Version vorhanden. Sie wird
                            während einer geöffneten Sitzung alle 60 Sekunden
                            erstellt.
                          </p>
                        ) : (
                          <div className="recoveryList">
                            {(recoveryVersions[row.id] || []).map((version) => (
                              <div className="recoveryRow" key={version.id}>
                                <time dateTime={version.createdAt}>
                                  {new Date(version.createdAt).toLocaleString(
                                    "de-DE",
                                  )}
                                </time>
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={restoringVersionId === version.id}
                                  onClick={() =>
                                    restoreRecoveryVersion(row.id, version)
                                  }
                                >
                                  {restoringVersionId === version.id
                                    ? "Wird wiederhergestellt …"
                                    : "Wiederherstellen"}
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
        {tab === "wissen" && <KnowledgeBase />}
        {tab === "agent" && <Agent />}
        {tab === "beschluesse" && (
          <DecisionRegister onOpenProtocol={(id) => void openProtocol(id)} />
        )}
        {tab === "schutz" && (
          <div className="securityPage">
            <VaultPanel />
            {folderBackupControls}
            <div className="securityHero">
              <div className="shield">◇</div>
              <div>
                <p className="eyebrow">Datenschutz von Anfang an</p>
                <h2>Verschlüsselt und nur in diesem Browser gespeichert.</h2>
                <p>
                  Protokolle, Versionen und Anlagen liegen AES-256-verschlüsselt
                  im Speicher dieses Browsers. Es gibt keinen Server, der
                  Protokollinhalte empfängt oder speichert.
                </p>
              </div>
            </div>
            <div className="securityCards">
              <article>
                <b>Passphrase statt Konto</b>
                <p>
                  Der Schlüssel wird beim Entsperren aus deiner Passphrase
                  abgeleitet und nur im Arbeitsspeicher gehalten. Nach 15
                  Minuten ohne Eingabe sperrt sich die App.
                </p>
              </article>
              <article>
                <b>Keine externe KI</b>
                <p>
                  Die Protokollerstellung arbeitet regelbasiert. Sitzungsdaten
                  werden nicht an einen externen KI-Dienst gesendet.
                </p>
              </article>
              <article>
                <b>Lokaler Dateiimport</b>
                <p>
                  PDF-, DOCX- und Textdateien werden direkt im Browser gelesen
                  und nirgendwohin übertragen.
                </p>
              </article>
              <article>
                <b>Keine Verbindungen nach außen</b>
                <p>
                  Eine Sicherheitsrichtlinie des Browsers verbietet der App,
                  Daten an fremde Server zu senden.
                </p>
              </article>
            </div>
            <div className="legalNote">
              <b>Hinweis zu § 34 BetrVG</b>
              <p>
                Das Protokoll enthält Felder für den Wortlaut von Beschlüssen
                und die Stimmenmehrheit. Unterschriften und die eigenhändig
                geführte Anwesenheitsliste müssen außerhalb der App ergänzt
                beziehungsweise beigefügt werden. Der Sitzungsassistent führt
                dafür eine Prüfliste „Nach der Sitzung“.
              </p>
            </div>
          </div>
        )}
      </section>
      {pseudoDialog && (
        <div className="modalBackdrop">
          <section
            className="modal extractModal"
            role="dialog"
            aria-label="Namen pseudonymisieren"
          >
            <div className="modalHead">
              <div>
                <p className="eyebrow">Datensparsamkeit</p>
                <h2>Namen pseudonymisieren</h2>
              </div>
              <button onClick={() => setPseudoDialog(null)}>×</button>
            </div>
            {pseudoDialog.done ? (
              <>
                <p className="micro">
                  Ersetzt in Notizen, Dialogen, Beschlüssen, TOP-Titeln und
                  Gästen. Diese Zuordnung speichert die App nicht. Notiere sie
                  bei Bedarf getrennt vom Protokoll, sonst ist der Bezug nicht
                  mehr herstellbar.
                </p>
                <table className="pseudoTable">
                  <tbody>
                    {pseudoDialog.done.map((row) => (
                      <tr key={row.name}>
                        <td>{row.alias}</td>
                        <td>{row.name}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="modalActions">
                  <button
                    className="primary"
                    onClick={() => setPseudoDialog(null)}
                  >
                    Fertig
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="micro">
                  Gefunden wurden bekannte Sprecher und Namen nach „Herr“,
                  „Frau“, „Kollege/Kollegin“. Weitere Namen kannst du ergänzen.
                  Vorsitz und Protokollführung bleiben unverändert, weil sie
                  unterschreiben. Vorher wird eine Version gespeichert, die du
                  im Archiv unter „Frühere Versionen“ wiederherstellen kannst.
                </p>
                {pseudoDialog.rows.length ? (
                  <fieldset className="extractChoice">
                    <legend>Namen und Platzhalter</legend>
                    {pseudoDialog.rows.map((row, i) => {
                      const count = pseudonymTexts(session)
                        .map((t) => plainText(t))
                        .join("\n")
                        .split(row.name).length - 1;
                      return (
                        <div className="pseudoRow" key={row.name}>
                          <label>
                            <input
                              type="checkbox"
                              checked={row.use}
                              onChange={(e) =>
                                setPseudoDialog({
                                  ...pseudoDialog,
                                  rows: pseudoDialog.rows.map((r, j) =>
                                    j === i ? { ...r, use: e.target.checked } : r,
                                  ),
                                })
                              }
                            />
                            {row.name} <small>({count}×)</small>
                          </label>
                          <input
                            type="text"
                            aria-label={`Platzhalter für ${row.name}`}
                            value={row.alias}
                            onChange={(e) =>
                              setPseudoDialog({
                                ...pseudoDialog,
                                rows: pseudoDialog.rows.map((r, j) =>
                                  j === i ? { ...r, alias: e.target.value } : r,
                                ),
                              })
                            }
                          />
                        </div>
                      );
                    })}
                  </fieldset>
                ) : (
                  <p className="registerEmpty">Keine Namen gefunden.</p>
                )}
                <form
                  className="pseudoAdd"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = pseudoDialog.manual.trim();
                    if (!name || pseudoDialog.rows.some((r) => r.name === name)) return;
                    setPseudoDialog({
                      ...pseudoDialog,
                      manual: "",
                      rows: [
                        ...pseudoDialog.rows,
                        { name, alias: alias(pseudoDialog.rows.length), use: true },
                      ],
                    });
                  }}
                >
                  <label>
                    Weiteren Namen ergänzen
                    <input
                      type="text"
                      value={pseudoDialog.manual}
                      onChange={(e) =>
                        setPseudoDialog({ ...pseudoDialog, manual: e.target.value })
                      }
                    />
                  </label>
                  <button type="submit" className="secondary">
                    Hinzufügen
                  </button>
                </form>
                <div className="modalActions">
                  <button
                    className="secondary"
                    onClick={() => setPseudoDialog(null)}
                  >
                    Abbrechen
                  </button>
                  <button
                    className="primary"
                    disabled={!pseudoDialog.rows.some((r) => r.use && r.alias.trim())}
                    onClick={() => {
                      const map = pseudoDialog.rows
                        .filter((r) => r.use && r.alias.trim())
                        .map(({ name, alias: a }) => ({ name, alias: a.trim() }));
                      void pseudonymize(map);
                    }}
                  >
                    Namen ersetzen
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {closingDialog && (
        <div className="modalBackdrop" onKeyDown={(e) => { if (e.key === "Escape") setClosingDialog(null); }}>
          <section className="modal closingModal" role="dialog" aria-modal="true" aria-label="Sitzung abschließen">
            <div className="modalHead">
              <div>
                <p className="eyebrow">Vor dem Abschluss</p>
                <h2>Sitzung abschließen</h2>
              </div>
              <button aria-label="Schließen" onClick={() => setClosingDialog(null)}>×</button>
            </div>
            {openClosingIssues.length ? (
              <div className="closingIssues">
                <p><strong>{openClosingIssues.length === 1 ? "1 Punkt ist noch offen:" : `${openClosingIssues.length} Punkte sind noch offen:`}</strong></p>
                <ul>
                  {openClosingIssues.map((issue) => <li key={issue}>{issue}</li>)}
                </ul>
                <p className="micro">Du kannst trotzdem abschließen. Die offenen Punkte erscheinen dann so im Protokoll.</p>
              </div>
            ) : (
              <p className="closingOk">Alle Angaben sind vollständig.</p>
            )}
            <label className="closingEnd">
              Ende der Sitzung
              <input
                type="time"
                autoFocus
                value={closingDialog.end}
                onChange={(e) => setClosingDialog({ end: e.target.value })}
              />
            </label>
            {afterChecks.some((check) => !check.done) && (
              <p className="micro">Nach der Sitzung: {afterChecks.filter((check) => !check.done).length} Punkte (Unterschriften, Abschriften), die du im Protokoll weiter abhaken kannst.</p>
            )}
            <div className="modalActions">
              <button className="secondary" onClick={() => setClosingDialog(null)}>
                Zurück zur Sitzung
              </button>
              <button
                className="primary"
                disabled={!isValidTime(closingDialog.end) || completingSession}
                onClick={() => {
                  const end = closingDialog.end;
                  setClosingDialog(null);
                  void completeSession(end);
                }}
              >
                {openClosingIssues.length ? "Trotzdem abschließen" : "Sitzung abschließen"}
              </button>
            </div>
          </section>
        </div>
      )}
      {extractDialog && (
        <div className="modalBackdrop">
          <section
            className="modal extractModal"
            role="dialog"
            aria-label="Auszug nach § 34 Abs. 2 BetrVG"
          >
            <div className="modalHead">
              <div>
                <p className="eyebrow">§ 34 Abs. 2 BetrVG</p>
                <h2>Auszug aus der Niederschrift</h2>
              </div>
              <button onClick={() => setExtractDialog(null)}>×</button>
            </div>
            <p className="micro">
              Arbeitgeber oder Gewerkschaftsbeauftragte erhalten nur den Teil
              der Niederschrift, an dem sie teilgenommen haben. Anwesenheit,
              Gäste, Gespräche außerhalb der Tagesordnung und Anlagen sind
              nicht enthalten.
            </p>
            <fieldset className="extractChoice">
              <legend>Empfänger</legend>
              {(
                [
                  ["arbeitgeber", "Arbeitgeber"],
                  ["gewerkschaft", "Gewerkschaft"],
                ] as const
              ).map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="extractRecipient"
                    checked={extractDialog.recipient === value}
                    onChange={() =>
                      setExtractDialog({ ...extractDialog, recipient: value })
                    }
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <fieldset className="extractChoice">
              <legend>Teilgenommen an</legend>
              {session.agenda.map((item) => (
                <label key={item.id}>
                  <input
                    type="checkbox"
                    checked={extractDialog.topIds.includes(item.id)}
                    onChange={(e) =>
                      setExtractDialog({
                        ...extractDialog,
                        topIds: e.target.checked
                          ? session.agenda
                              .map((a) => a.id)
                              .filter(
                                (id) =>
                                  id === item.id ||
                                  extractDialog.topIds.includes(id),
                              )
                          : extractDialog.topIds.filter((id) => id !== item.id),
                      })
                    }
                  />
                  TOP {item.number} – {item.title || "ohne Titel"}
                  {item.confidential && <span className="confidentialTag">vertraulich</span>}
                </label>
              ))}
            </fieldset>
            <label className="extractDiscussion">
              <input
                type="checkbox"
                checked={extractDialog.discussion}
                onChange={(e) =>
                  setExtractDialog({
                    ...extractDialog,
                    discussion: e.target.checked,
                  })
                }
              />
              Diskussion und Wortbeiträge aufnehmen (sonst nur Beschluss und
              Abstimmung)
            </label>
            <div className="modalActions">
              <button
                className="secondary"
                onClick={() => setExtractDialog(null)}
              >
                Abbrechen
              </button>
              <button
                className="primary"
                disabled={!extractDialog.topIds.length}
                onClick={() => {
                  const text = confidentialWarning(session.agenda.filter((item) => extractDialog.topIds.includes(item.id)), "Der Auszug");
                  if (text && !window.confirm(text)) return;
                  const html = buildProtocolHtml(extractDialog);
                  setExtractDialog(null);
                  void printProtocol(html);
                }}
              >
                Auszug als PDF speichern / drucken
              </button>
            </div>
          </section>
        </div>
      )}
      {showVote && (
        <VoteModal
          value={current.vote}
          present={present}
          fixedMembers={session.fixedMembers}
          onClose={() => setShowVote(false)}
          onSave={(v) => {
            updateTop({ vote: v });
            setShowVote(false);
          }}
        />
      )}
      {showHandwriting && (
        <div className="modalBackdrop">
          <section className="modal handwritingModal">
            <div className="modalHead">
              <div>
                <p className="eyebrow">Lokale Handschrifterkennung</p>
                <h2>Papiernotizen übernehmen</h2>
              </div>
              <button onClick={() => setShowHandwriting(false)}>×</button>
            </div>
            <p className="scanHint">
              Fotografiere das Blatt möglichst gerade, hell und ohne Schatten
              oder wähle eine PDF-Datei aus. Bilder und PDF-Dateien werden lokal
              verarbeitet und nicht in die Protokolldatenbank hochgeladen.
            </p>
            <div className="scanGrid">
              <div className="scanSource">
                <label className="scanDrop">
                  ▧<b>Foto aufnehmen oder PDF auswählen</b>
                  <span>JPG, PNG, HEIC oder PDF · maximal 25 PDF-Seiten</span>
                  <input
                    type="file"
                    accept="image/*,.pdf,application/pdf"
                    onChange={(e) =>
                      e.target.files?.[0] &&
                      recognizeHandwriting(e.target.files[0])
                    }
                  />
                </label>
                {ocrImage && (
                  <img src={ocrImage} alt="Vorschau der Papiernotizen" />
                )}
                {!ocrImage && ocrFileName.toLowerCase().endsWith(".pdf") && (
                  <div className="pdfPreview">
                    <span>PDF</span>
                    <div>
                      <b>{ocrFileName}</b>
                      <small>Wird ausschließlich lokal verarbeitet</small>
                    </div>
                  </div>
                )}
              </div>
              <div className="scanResult">
                <div className="scanStatus">
                  <span>{ocrStatus}</span>
                  <b>{ocrProgress}%</b>
                </div>
                <div className="progressTrack">
                  <i style={{ width: `${ocrProgress}%` }} />
                </div>
                <label>
                  Erkannter Text
                  <textarea
                    value={ocrText}
                    onChange={(e) => setOcrText(e.target.value)}
                    placeholder="Der erkannte Text erscheint hier und kann vor der Übernahme korrigiert werden."
                  />
                </label>
              </div>
            </div>
            <p className="micro">
              Bei gescannten PDFs und Handschrift können Namen, Abkürzungen und
              unleserliche Stellen falsch erkannt werden. Bitte den Text vor der
              Übernahme kontrollieren.
            </p>
            <div className="modalActions">
              <button
                className="secondary"
                onClick={() => setShowHandwriting(false)}
              >
                Abbrechen
              </button>
              <button
                className="secondary"
                disabled={!ocrText.trim()}
                onClick={() => applyHandwriting("replace")}
              >
                Live-Notizen ersetzen
              </button>
              <button
                className="primary"
                disabled={!ocrText.trim()}
                onClick={() => applyHandwriting("append")}
              >
                An Live-Notizen anhängen
              </button>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

function RichTextNotesEditor({
  itemId,
  value,
  onChange,
  onAutoDialogue,
  label = "Live-Notizen",
  placeholder = "Wortbeiträge, Argumente, Aufgaben und Fristen während der Sitzung festhalten …",
  compact = false,
}: {
  itemId: string;
  value: string;
  onChange: (value: string) => void;
  onAutoDialogue?: (speaker: string, text: string) => void;
  label?: string;
  placeholder?: string;
  compact?: boolean;
}) {
  const editorRef = useRef<HTMLDivElement | null>(null);

  function parseDialogueLine(line: string) {
    const normalized = line.replace(/\u00a0/g, " ").trim();
    const match = normalized.match(/^([^:\n]{2,80}):\s*(.+)$/u);
    if (!match) return null;
    const speaker = match[1].trim().replace(/\s+/g, " ");
    const text = match[2].trim();
    const excludedLabels = new Set([
      "top",
      "notiz",
      "hinweis",
      "aufgabe",
      "termin",
      "beschluss",
      "ergebnis",
      "abstimmung",
      "diskussion",
    ]);
    if (
      !text ||
      excludedLabels.has(speaker.toLocaleLowerCase()) ||
      !/^[\p{L}][\p{L}\p{M}.'’ -]*$/u.test(speaker)
    )
      return null;
    return { speaker, text };
  }

  function placeCaretIn(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function detectDialogueOnEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || !selection.isCollapsed) return;
    const anchor = selection.anchorNode;
    if (!anchor || !editor.contains(anchor)) return;

    let lineElement =
      anchor.nodeType === Node.ELEMENT_NODE
        ? (anchor as HTMLElement)
        : anchor.parentElement;
    while (lineElement?.parentElement && lineElement.parentElement !== editor)
      lineElement = lineElement.parentElement;

    const directLine =
      lineElement?.parentElement === editor &&
      (lineElement.tagName === "P" || lineElement.tagName === "DIV")
        ? lineElement
        : null;
    const rangeToEnd = document.createRange();
    rangeToEnd.selectNodeContents(directLine || editor);
    try {
      rangeToEnd.setStart(anchor, selection.anchorOffset);
    } catch {
      return;
    }
    if (rangeToEnd.toString().trim()) return;

    const lineText = directLine
      ? directLine.textContent || ""
      : editor.childElementCount === 0
        ? editor.textContent || ""
        : "";
    const detected = parseDialogueLine(lineText);
    if (!detected) return;

    event.preventDefault();
    const nextLine = document.createElement("p");
    nextLine.appendChild(document.createElement("br"));
    if (directLine) directLine.replaceWith(nextLine);
    else editor.replaceChildren(nextLine);
    onChange(editor.innerHTML);
    onAutoDialogue?.(detected.speaker, detected.text);
    requestAnimationFrame(() => placeCaretIn(nextLine));
  }

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || document.activeElement === editor) return;
    const next = editorNotesHtml(value);
    if (editor.innerHTML !== next) editor.innerHTML = next;
  }, [itemId, value]);

  function execute(command: string, commandValue?: string) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    document.execCommand(command, false, commandValue);
    onChange(editor.innerHTML);
  }

  const tools = [
    { command: "undo", label: "↶", title: "Rückgängig" },
    { command: "redo", label: "↷", title: "Wiederholen" },
    { divider: true },
    { command: "bold", label: "B", title: "Fett", className: "toolBold" },
    {
      command: "italic",
      label: "K",
      title: "Kursiv",
      className: "toolItalic",
    },
    {
      command: "underline",
      label: "U",
      title: "Unterstrichen",
      className: "toolUnderline",
    },
    { divider: true },
    {
      command: "formatBlock",
      value: "h4",
      label: "Themenüberschrift",
      title: "Absatz als Themenüberschrift formatieren",
    },
    {
      command: "formatBlock",
      value: "p",
      label: "Normaler Text",
      title: "Absatz als normalen Text formatieren",
    },
    {
      command: "insertUnorderedList",
      label: "• Liste",
      title: "Aufzählung",
    },
    {
      command: "insertOrderedList",
      label: "1. Liste",
      title: "Nummerierte Liste",
    },
    {
      command: "formatBlock",
      value: "blockquote",
      label: "„ “",
      title: "Zitat",
    },
    { divider: true },
    {
      command: "removeFormat",
      label: "T×",
      title: "Formatierung entfernen",
    },
  ] as const;

  return (
    <div
      className={`fieldLabel richTextField ${compact ? "compactRichTextField" : ""}`}
    >
      <span>{label}</span>
      <div
        className="noteToolbar"
        role="toolbar"
        aria-label={`Textformatierung für ${label}`}
      >
        {tools.map((tool, index) =>
          "divider" in tool ? (
            <span className="toolbarDivider" key={`divider-${index}`} />
          ) : (
            <button
              type="button"
              key={`${tool.command}-${tool.title}`}
              className={"className" in tool ? tool.className : undefined}
              title={tool.title}
              aria-label={tool.title}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                execute(tool.command, "value" in tool ? tool.value : undefined)
              }
            >
              {tool.label}
            </button>
          ),
        )}
      </div>
      <div
        ref={editorRef}
        className="notesEditor"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-placeholder={placeholder}
        aria-label={label}
        onKeyDown={(event) => {
          const selection = window.getSelection();
          const anchor = selection?.anchorNode;
          const element = anchor?.nodeType === Node.ELEMENT_NODE
            ? anchor as HTMLElement : anchor?.parentElement;
          const heading = element?.closest("h4");
          if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey &&
              !event.metaKey && !event.altKey && !event.nativeEvent.isComposing &&
              heading && editorRef.current?.contains(heading) && selection?.isCollapsed) {
            const remaining = document.createRange();
            remaining.selectNodeContents(heading);
            remaining.setStart(anchor!, selection.anchorOffset);
            if (!remaining.toString()) {
              event.preventDefault();
              const paragraph = document.createElement("p");
              paragraph.appendChild(document.createElement("br"));
              heading.after(paragraph);
              placeCaretIn(paragraph);
              onChange(editorRef.current.innerHTML);
              return;
            }
          }
          if (onAutoDialogue) detectDialogueOnEnter(event);
        }}
        onInput={(e) => onChange(e.currentTarget.innerHTML)}
        onBlur={(e) => onChange(e.currentTarget.innerHTML)}
        onPaste={(e) => {
          e.preventDefault();
          document.execCommand(
            "insertText",
            false,
            e.clipboardData.getData("text/plain"),
          );
          setTimeout(() => {
            if (editorRef.current) onChange(editorRef.current.innerHTML);
          }, 0);
        }}
      />
      {onAutoDialogue && (
        <small className="dialogueAutoHint">
          <strong>Automatischer Dialog:</strong> Schreibe beispielsweise
          <code> Maria Müller: Wir sollten den Termin verschieben.</code> und
          drücke Enter. Der Beitrag wird dem Dialog zugeordnet und der Name für
          weitere Beiträge gespeichert.
        </small>
      )}
      <small className="formatHint">
        Mit „Themenüberschrift“ gliederst du deine Notizen. Nach der Überschrift
        beginnt Enter einen normalen Absatz. Für das nächste Thema setzt du
        eine weitere Überschrift.
      </small>
    </div>
  );
}

const dialogueKinds: DialogueKind[] = [
  "Wortbeitrag",
  "Vorschlag",
  "Einwand",
  "Frage",
  "Antwort",
];

function DialogueCapture({
  itemId,
  people,
  entries,
  topic,
  onTopicChange,
  onPeopleChange,
  onChange,
}: {
  itemId: string;
  people: string[];
  entries: DialogueEntry[];
  topic: string;
  onTopicChange: (topic: string) => void;
  onPeopleChange: (people: string[]) => void;
  onChange: (entries: DialogueEntry[]) => void;
}) {
  const contributionRef = useRef<HTMLTextAreaElement | null>(null);
  const topicRef = useRef<HTMLInputElement | null>(null);
  const [speaker, setSpeaker] = useState("Ein Mitglied");
  const [kind, setKind] = useState<DialogueKind>("Wortbeitrag");
  const [text, setText] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    setSpeaker("Ein Mitglied");
    setKind("Wortbeitrag");
    setText("");
    setNewPerson("");
    setEditingId(null);
  }, [itemId]);

  function addPerson() {
    const cleanName = newPerson.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!cleanName) return;
    const existing = people.find(
      (person) => person.toLocaleLowerCase() === cleanName.toLocaleLowerCase(),
    );
    const selected = existing || cleanName;
    if (!existing) onPeopleChange([...people, selected].slice(0, 50));
    setSpeaker(selected);
    setNewPerson("");
    contributionRef.current?.focus();
  }

  function removePerson(person: string) {
    onPeopleChange(people.filter((name) => name !== person));
    if (speaker === person) setSpeaker("Ein Mitglied");
  }

  function saveContribution() {
    const cleanText = text.trim();
    if (!cleanText || !speaker) return;
    if (editingId) {
      onChange(
        entries.map((entry) =>
          entry.id === editingId
            ? { ...entry, speaker, kind, topic: topic.trim(), text: cleanText }
            : entry,
        ),
      );
    } else {
      onChange([...entries, { id: makeId(), speaker, kind, topic: topic.trim(), text: cleanText }]);
    }
    setText("");
    setEditingId(null);
    setKind("Wortbeitrag");
    requestAnimationFrame(() => contributionRef.current?.focus());
  }

  function editContribution(entry: DialogueEntry) {
    onTopicChange(entry.topic || "");
    setSpeaker(entry.speaker);
    setKind(entry.kind);
    setText(entry.text);
    setEditingId(entry.id);
    requestAnimationFrame(() => contributionRef.current?.focus());
  }

  function cancelEdit() {
    setEditingId(null);
    setText("");
    setKind("Wortbeitrag");
  }

  function moveContribution(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= entries.length) return;
    const reordered = [...entries];
    [reordered[index], reordered[target]] = [
      reordered[target],
      reordered[index],
    ];
    onChange(reordered);
  }

  return (
    <section className="dialogueCapture" aria-label="Dialog erfassen">
      <div className="dialogueForm">
        <div className="dialogueQuickTitle">
          <strong>Schneller Dialog</strong>
          <span>{entries.length} Beiträge</span>
        </div>
        <div className="dialogueTopicField">
          <label htmlFor={`topic-${itemId}`}>Themenüberschrift</label>
          <div className="dialogueTopicControls">
            <input
              ref={topicRef}
              id={`topic-${itemId}`}
              list={`topics-${itemId}`}
              value={topic}
              maxLength={200}
              placeholder="Thema eingeben oder vorhandenes Thema auswählen …"
              onChange={(event) => onTopicChange(event.target.value)}
            />
            <datalist id={`topics-${itemId}`}>
              {Array.from(new Set(entries.map((entry) => entry.topic).filter(Boolean))).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <button type="button" className="secondary" onClick={() => {
              // Ein noch nicht übernommener Beitrag bleibt erhalten und gehört dann zum neuen Thema.
              // Nur beim Bearbeiten eines bestehenden Beitrags wird nach dem Verwerfen von Änderungen gefragt.
              if (editingId) {
                const original = entries.find((entry) => entry.id === editingId);
                if (original && text !== original.text && !window.confirm("Die Änderungen an diesem Beitrag sind noch nicht übernommen. Verwerfen und neues Thema beginnen?")) return;
                cancelEdit();
              }
              onTopicChange("");
              topicRef.current?.focus();
            }}>＋ Neues Thema</button>
          </div>
          <small>Weitere Beiträge werden diesem Thema zugeordnet, bis du das Thema wechselst. Bestehende Beiträge kannst du über „Bearbeiten“ zuordnen.</small>
        </div>
        <div className="dialogueFormRow">
          <label>
            Sprecher
            <select
              value={speaker}
              onChange={(event) => setSpeaker(event.target.value)}
            >
              <option>Ein Mitglied</option>
              {speaker !== "Ein Mitglied" && !people.includes(speaker) && (
                <option>{speaker}</option>
              )}
              {people.map((person) => (
                <option key={person}>{person}</option>
              ))}
            </select>
          </label>
          <label>
            Beitragsart
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as DialogueKind)}
            >
              {dialogueKinds.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="quickSpeakers" aria-label="Sprecher-Schnellwahl">
          <button
            type="button"
            className={speaker === "Ein Mitglied" ? "active" : ""}
            onClick={() => setSpeaker("Ein Mitglied")}
          >
            Ohne Namensnennung
          </button>
          {people.map((person) => (
            <span className="quickSpeaker" key={person}>
              <button
                type="button"
                className={speaker === person ? "active" : ""}
                onClick={() => setSpeaker(person)}
              >
                {person}
              </button>
              <button
                type="button"
                className="removeQuickSpeaker"
                aria-label={`${person} aus der Schnellwahl entfernen`}
                title="Person aus der Schnellwahl entfernen"
                onClick={() => removePerson(person)}
              >
                ×
              </button>
            </span>
          ))}
        </div>

        <div className="newPersonRow">
          <input
            value={newPerson}
            maxLength={80}
            placeholder="Neue Person zur Schnellwahl hinzufügen …"
            aria-label="Neue Person hinzufügen"
            onChange={(event) => setNewPerson(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addPerson();
              }
            }}
          />
          <button
            type="button"
            className="secondary"
            disabled={!newPerson.trim()}
            onClick={addPerson}
          >
            ＋ Person
          </button>
        </div>

        <label className="contributionField">
          Wortbeitrag von <strong>{speaker}</strong>
          <textarea
            ref={contributionRef}
            value={text}
            placeholder="Kernaussage sachlich und möglichst kurz festhalten …"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                event.preventDefault();
                saveContribution();
              }
            }}
          />
        </label>

        <div className="dialogueFormActions">
          <small>Strg + Enter übernimmt den Beitrag sofort.</small>
          <div>
            {editingId && (
              <button type="button" className="secondary" onClick={cancelEdit}>
                Abbrechen
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={!text.trim()}
              onClick={saveContribution}
            >
              {editingId ? "Änderungen speichern" : "Beitrag übernehmen"}
            </button>
          </div>
        </div>
      </div>

      <div className="dialogueEntries">
        {entries.length === 0 ? (
          <div className="dialogueEmpty">
            <strong>Noch keine Dialogbeiträge</strong>
            <span>
              Sprecher auswählen, Kernaussage notieren und Beitrag übernehmen.
            </span>
          </div>
        ) : (
          entries.map((entry, index) => (
            <Fragment key={entry.id}>
              {(entry.topic?.trim() && (index === 0 || entry.topic.trim() !== (entries[index - 1].topic || "").trim())) && (
                <h3 className="dialogueTopicHeading">{entry.topic.trim()}</h3>
              )}
            <article className="dialogueEntry">
              <div className="dialogueEntryNumber">{index + 1}</div>
              <div className="dialogueEntryContent">
                <div className="dialogueEntryHead">
                  <strong>{entry.speaker}</strong>
                  <span>{entry.kind}</span>
                </div>
                <p>{entry.text}</p>
              </div>
              <div className="dialogueEntryActions">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => moveContribution(index, -1)}
                  aria-label="Beitrag nach oben verschieben"
                  title="Nach oben"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={index === entries.length - 1}
                  onClick={() => moveContribution(index, 1)}
                  aria-label="Beitrag nach unten verschieben"
                  title="Nach unten"
                >
                  ↓
                </button>
                <button
                  type="button"
                  onClick={() => editContribution(entry)}
                  aria-label="Beitrag bearbeiten"
                  title="Bearbeiten"
                >
                  ✎
                </button>
                <button
                  type="button"
                  className="dialogueDelete"
                  onClick={() => {
                    onChange(entries.filter((item) => item.id !== entry.id));
                    if (editingId === entry.id) cancelEdit();
                  }}
                  aria-label="Beitrag löschen"
                  title="Löschen"
                >
                  ×
                </button>
              </div>
            </article>
            </Fragment>
          ))
        )}
      </div>
    </section>
  );
}

function Registration({
  account,
  onSaved,
}: {
  account: { email: string; fullName?: string | null } | null;
  onSaved: (profile: any) => void;
}) {
  const nameParts = (account?.fullName || "").trim().split(/\s+/);
  const [form, setForm] = useState({
    firstName: nameParts[0] || "",
    lastName: nameParts.slice(1).join(" "),
    employer: "",
    committee: "Örtlicher Betriebsrat",
  });
  const [error, setError] = useState("");
  const set = (key: keyof typeof form, value: string) =>
    setForm((v) => ({ ...v, [key]: value }));
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const response = await fetch("/api/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(form),
    });
    const data = await response.json();
    if (!response.ok) {
      setError(data.error || "Das Profil konnte nicht gespeichert werden.");
      return;
    }
    onSaved(data.profile);
  }
  return (
    <main className="registerShell">
      <section className="registerCard">
        <div className="registerIntro">
          <div className="brandMark">PP</div>
          <p className="eyebrow">Erste Anmeldung</p>
          <h1>
            Willkommen bei
            <br />
            ProtokollPilot.
          </h1>
          <p>
            Vervollständige einmalig dein persönliches Profil. Danach gelangst
            du bei jeder Anmeldung direkt zu deinen Sitzungen und Protokollen.
          </p>
          <div className="accountInfo">
            <b>Lokaler Tresor</b>
            <span>Nur in diesem Browser, verschlüsselt</span>
          </div>
        </div>
        <form onSubmit={submit}>
          <h2>Profil einrichten</h2>
          <p className="formHint">
            Alle Felder sind erforderlich.
          </p>
          <div className="formGrid">
            <label>
              Vorname
              <input
                required
                autoComplete="given-name"
                value={form.firstName}
                onChange={(e) => set("firstName", e.target.value)}
              />
            </label>
            <label>
              Nachname
              <input
                required
                autoComplete="family-name"
                value={form.lastName}
                onChange={(e) => set("lastName", e.target.value)}
              />
            </label>
            <label>
              Speicherort
              <input readOnly value="Dieser Browser (verschlüsselt)" />
            </label>
            <label className="span2">
              Arbeitgeber
              <input
                required
                value={form.employer}
                onChange={(e) => set("employer", e.target.value)}
              />
            </label>
            <label className="span2">
              Betriebsratsgremium
              <input
                required
                value={form.committee}
                onChange={(e) => set("committee", e.target.value)}
                placeholder="z. B. Örtlicher Betriebsrat"
              />
            </label>
          </div>
          <div className="passwordNotice">
            <b>Geschützt durch deine Passphrase</b>
            <span>
              Das Profil wird wie alle Protokolle verschlüsselt in diesem
              Browser gespeichert.
            </span>
          </div>
          {error && <p className="formError">{error}</p>}
          <button className="primary full" type="submit">
            Profil speichern und App öffnen
          </button>
        </form>
      </section>
    </main>
  );
}

function VoteModal({
  value,
  present,
  fixedMembers,
  onClose,
  onSave,
}: {
  value?: Vote;
  present: number;
  fixedMembers: number;
  onClose: () => void;
  onSave: (v: Vote) => void;
}) {
  const [v, setV] = useState<Vote>({
    yes: value?.yes ?? 0,
    no: value?.no ?? 0,
    abstain: value?.abstain ?? 0,
    notPresent: value?.notPresent ?? 0,
    eligible: value?.eligible ?? present,
    wording: value?.wording ?? "",
  });
  const total = v.yes + v.no + v.abstain;
  const voteCheck = voteQuorum(fixedMembers, v);
  const set = (k: keyof Vote, val: any) => setV((x) => ({ ...x, [k]: val }));
  return (
    <div className="modalBackdrop">
      <section className="modal">
        <div className="modalHead">
          <div>
            <p className="eyebrow">Beschlussfassung</p>
            <h2>Abstimmung erfassen</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          Beschlusswortlaut
          <textarea
            value={v.wording}
            onChange={(e) => set("wording", e.target.value)}
            placeholder="Der Betriebsrat beschließt …"
          />
        </label>
        <div className="voteGrid">
          <label className="yes">
            Ja-Stimmen
            <input
              type="number"
              min="0"
              value={v.yes}
              onChange={(e) => set("yes", +e.target.value)}
            />
          </label>
          <label className="no">
            Nein-Stimmen
            <input
              type="number"
              min="0"
              value={v.no}
              onChange={(e) => set("no", +e.target.value)}
            />
          </label>
          <label className="abstain">
            Enthaltungen
            <input
              type="number"
              min="0"
              value={v.abstain}
              onChange={(e) => set("abstain", +e.target.value)}
            />
          </label>
          <label className="notPresent">
            Nicht anwesend
            <input
              type="number"
              min="0"
              value={v.notPresent}
              onChange={(e) => set("notPresent", +e.target.value)}
            />
          </label>
        </div>
        <div className="voteResult">
          <span>
            Abgegebene Stimmen: <b>{total}</b> · Nicht anwesend:{" "}
            <b>{v.notPresent}</b>
          </span>
          {total === 0 ? (
            <strong className="pendingResult">Stimmen eintragen</strong>
          ) : (
            <strong className={v.yes > v.no ? "accepted" : "rejected"}>
              {v.yes > v.no ? "Voraussichtlich angenommen" : "Nicht angenommen"}
            </strong>
          )}
        </div>
        <p className={`quorumStatus quorum-${voteCheck.state}`} role="status">
          <b>§ 33 Abs. 2 BetrVG</b>
          {voteCheck.text}
          {total > present && (
            <small>
              Mehr Stimmen als Anwesende ({present}) – bitte Anwesenheit oder Stimmen prüfen.
            </small>
          )}
        </p>
        <p className="micro">
          Die App zeigt nur eine rechnerische Orientierung. Beschlussfähigkeit,
          erforderliche Mehrheit und mögliche Stimmverbote sind im Einzelfall
          rechtlich zu prüfen.
        </p>
        <div className="modalActions">
          <button className="secondary" onClick={onClose}>
            Abbrechen
          </button>
          <button className="primary" onClick={() => onSave(v)}>
            Abstimmung übernehmen
          </button>
        </div>
      </section>
    </div>
  );
}
