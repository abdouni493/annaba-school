"use client";

import * as React from "react";
import { useState, useEffect } from "react";
import { LoadMoreSentinel } from "@/components/ui/LoadMoreSentinel";
import { useData, uid } from "@/lib/store/data";
import { studentCardSummaries } from "@/lib/studentCardSummary";
import { deleteRoleUser } from "@/lib/accounts/users";
import { Card, CardBody } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { Input, Select } from "@/components/ui/SearchInput";
import {
  Trash2,
  Edit,
  Eye,
  Plus,
  MoreVertical,
  Search,
  Printer,
  User,
  BookOpen,
  History,
  CheckCircle,
  Scan,
  Bell,
  Send,
  AlertTriangle,
  MessageCircle,
  Repeat,
  Receipt,
  Wallet,
  Users,
  Gift,
  GraduationCap,
  Phone,
  ChevronRight,
  ChevronDown,
  X,
} from "lucide-react";
import type {
  AbsencePenalty,
  AttendanceRecord,
  AttendanceStatus,
  Payment,
  Student,
  SubscriptionPlan,
} from "@/lib/types";
import {
  daysUntil,
  discountLabel,
  enrollmentLabel,
  formatDateFr,
  formatDays,
  monthlyPriceOf,
  netPriceFor,
  remainingSeances,
  studentDebt,
  studentEnrollments,
  studentPayments,
  totalRemainingSeances,
  EXPIRY_WARNING_DAYS,
} from "@/lib/helpers";
import { useSettings } from "@/lib/store/settings";
import { printHtmlDocument } from "@/lib/print";
import { buildStudentPaymentsReport } from "@/lib/reports/studentPayments";
import { paymentReceiptHtml } from "@/lib/reports/documents";
import { useCan } from "@/lib/usePermissions";
import { speakMessage, speechCaseForScan } from "@/lib/speech";
import { useToast } from "@/lib/store/toast";
import {
  WhatsAppMessageModal,
  type WhatsAppRecipient,
  type WhatsAppStudentContext,
} from "@/components/whatsapp/WhatsAppMessageModal";
import { isSendablePhone } from "@/lib/whatsapp/phone";
import { buildBalanceAlert } from "@/lib/whatsapp/alert";
import {
} from "@/components/students/ClassTimingPicker";
import { AttendanceBreakdown } from "@/components/students/AttendanceBreakdown";
import { CreateStudentModal } from "@/components/students/CreateStudentModal";
import { StudentSituationModal } from "@/components/students/StudentSituationModal";
import { formatDA, positiveMoney } from "@/lib/utils";
import { SoldManagerModal } from "@/components/students/SoldManagerModal";
import {
  ChargeCard,
  ChargeFormModal,
  StudentChargesModal,
} from "@/components/students/StudentCharges";
import {
  cycleSizeOf,
  currentCycleIndex,
  enrollmentCycles,
  registrationNumberOf,
  soldFor,
  soldStatus,
  schoolAdvancedRows,
  studentChargeDebt,
  studentChargesOf,
  studentCaseLabel,
  studentCaseTone,
  studentListPrice,
  studentMatches,
  caseReductionLabel,
  reductionForSub,
  isFreeSub,
  studentFullyFree,
  studentSoldDebt,
  isArchivedSub,
  studentSoloSeances,
  subscriptionTitleOf,
  studentSubscriptionHistory,
  soloSeanceTotals,
  todayIso,
  unsubscribedAtOf,
} from "@/lib/helpers";

/**
 * ENCAISSER LES FRAIS D'INSCRIPTION — en une fois, ou en plusieurs.
 *
 * L'alerte de la carte ouvre cet écran. La réception saisit ce que la famille
 * remet aujourd'hui : l'argent entre en caisse, la ligne part dans l'historique
 * des paiements de l'élève, et ce qui n'a pas été versé RESTE DÛ — l'alerte
 * demeure alors sur sa carte, avec le solde réduit d'autant. Elle ne disparaît
 * que le jour où il ne reste plus rien.
 */
function RegistrationFeeModal({
  student,
  onClose,
}: {
  student: Student;
  onClose: () => void;
}) {
  const payRegistrationFee = useData((s) => s.payRegistrationFee);
  const { addToast } = useToast();
  const due = Math.max(0, student.registrationDue ?? 0);
  const [amount, setAmount] = useState<number>(due);
  const [date, setDate] = useState<string>(todayIso());
  const [busy, setBusy] = useState(false);

  const take = Math.min(Math.max(0, amount || 0), due);
  const left = Math.max(0, due - take);

  const submit = async () => {
    if (take <= 0) return;
    setBusy(true);
    const res = await payRegistrationFee({ studentId: student.id, amount: take, date });
    setBusy(false);
    if (!res.ok) {
      addToast({ type: "danger", title: "Encaissement impossible", message: "Rien n'était dû." });
      return;
    }
    addToast({
      type: "success",
      title: "Frais d'inscription encaissés",
      message:
        (res.left ?? 0) > 0
          ? `${formatDA(res.paid ?? 0)} encaissés — il reste ${formatDA(res.left ?? 0)} à régler.`
          : `${formatDA(res.paid ?? 0)} encaissés — plus rien à régler.`,
      studentName: `${student.firstName} ${student.lastName}`,
    });
    onClose();
  };

  return (
    <Modal open onClose={onClose} title="Frais d'inscription">
      <div className="space-y-4">
        <div className="rounded-xl border border-danger/40 bg-danger/5 p-3">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-danger">
            Encore dus
          </span>
          <strong className="block text-xl text-danger">{formatDA(due)}</strong>
          <span className="block text-[10px] text-muted">
            {student.firstName} {student.lastName}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-muted">
              Encaissé maintenant (DA)
            </label>
            <Input
              type="number"
              min={0}
              max={due}
              step="0.01"
              value={amount || ""}
              onChange={(e) =>
                setAmount(Math.min(Math.max(0, Number(e.target.value.replace(",", ".")) || 0), due))
              }
              placeholder="0"
            />
          </div>
          <div>
            <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-muted">
              Date du versement
            </label>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setAmount(due)}
            className="text-[10px] font-bold text-primary hover:underline"
          >
            Tout régler ({formatDA(due)})
          </button>
          <button
            type="button"
            onClick={() => setAmount(Math.round((due / 2) * 100) / 100)}
            className="text-[10px] font-bold text-primary hover:underline"
          >
            La moitié
          </button>
        </div>

        <p
          className={`rounded-xl p-2.5 text-[11px] font-semibold ${
            left > 0 ? "bg-warning/10 text-warning" : "bg-success/10 text-success"
          }`}
        >
          {left > 0
            ? `${formatDA(left)} resteront dus — l'alerte reste sur sa carte jusqu'au solde.`
            : "Rien ne restera dû : l'alerte disparaît de sa carte."}
        </p>

        <div className="flex justify-end gap-2 border-t border-line pt-3">
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Annuler
          </Button>
          <Button onClick={submit} disabled={busy || take <= 0}>
            {busy ? "Encaissement…" : `Encaisser ${formatDA(take)}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * RENDRE LA LISTE PAR LOTS, PAS D'UN SEUL COUP.
 *
 * Peindre des milliers de cartes d'élèves en une passe gelait l'écran : sur une
 * école de 5 000 inscrits, la première ouverture et CHAQUE frappe de recherche
 * re-rendaient toutes les cartes (mesuré à ~7 s à l'ouverture, ~2,4 s par
 * frappe). On n'affiche donc qu'un lot de cartes à la fois ; la recherche, les
 * filtres et les totaux portent toujours sur TOUS les élèves — rien n'est caché,
 * « Afficher plus » agrandit simplement la fenêtre.
 */
const STUDENT_WINDOW = 100;

export function StudentsPage() {
  const db = useData();
  // Keystrokes, filters and modal state do not change the financial snapshot.
  // Share these values across cards, filter counts and alert totals.
  const cardSummaries = React.useMemo(() => studentCardSummaries(db), [db]);
  const can = useCan("students");
  const {
    school,
    students,
    subscriptions,
    sessions,
    classes,
    modules,
    teachers,
    groups,
    salles,
    coursework,
    enrollments,
    payments,
    attendance,
    absencePenalties,
    parents,
    classCategories,
    studentCredentials,
    push,
    deleteFrom,
    scanCard,
    cancelAttendance,
    updateAttendance,
    deleteAbsencePenalty,
    unsubscribeStudent,
    subscribeStudent,
    updateStudentPayment,
    deleteStudentPayment,
  } = db;

  const { language, autoSendWhatsapp, autoSendEmail, setAutoSendWhatsapp, setAutoSendEmail } = useSettings();
  const { addToast } = useToast();

  // Search & Filtering
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState<"all" | "debt" | "paid" | "free" | "soon">("all");
  // Combien de cartes sont peintes. Repart du premier lot dès que la recherche
  // ou le filtre change (remis à zéro sur place, voir les gestionnaires plus bas)
  // — sinon une recherche large resterait repliée.
  const [visibleCount, setVisibleCount] = useState(STUDENT_WINDOW);
  const [openAlerts, setOpenAlerts] = useState<{ advances: boolean; expiry: boolean }>({ advances: false, expiry: false });

  // Modals
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  /** the fiche being edited — the create screen, pre-filled */
  const [editStudent, setEditStudent] = useState<Student | null>(null);
  /** « Situation d'un élève » : rechercher, choisir un emploi du temps et lire
   *  ses présences du mois avec ce qu'il reste à payer */
  const [situationOpen, setSituationOpen] = useState(false);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  /** "Payer & recharger" — the ONE money action of a card. */
  const [soldStudent, setSoldStudent] = useState<Student | null>(null);
  const [isScanOpen, setIsScanOpen] = useState(false);
  const [isAlertLowBalanceOpen, setIsAlertLowBalanceOpen] = useState(false);
  const [selectedAlertStudentIds, setSelectedAlertStudentIds] = useState<string[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);

  // WhatsApp — fenêtre d'envoi partagée par les boutons « élève » et « parent »
  const [waTarget, setWaTarget] = useState<{
    recipients: WhatsAppRecipient[];
    students: WhatsAppStudentContext[];
    defaultRecipientIds: string[];
  } | null>(null);
  const [sendingAlerts, setSendingAlerts] = useState(false);


  // ---- Student billing case (normal by default) ---------------------------

  // Form: inscriptions taken WHILE creating the student — reception searches the
  // student's class, the class opens its timings, and one or several of them are
  // ticked. Each ticked timing is one inscription, stored on the new student
  // exactly like the "Affecter des abonnements" modal stores them.

  // Form: the first recharge, paid at the desk on the same screen. It credits ONE
  // of the inscriptions above and is written to the student's payment history
  // through the very same store action the "Payer des séances" modal uses.

  // Form: renewing an inscription (replaces the old money "recharge")
  /** the renewal screen shows the student's own inscriptions; this opens the
   *  rest of the catalogue, for the rarer "sell him a new module" case */
  // "seance" = N séances at the unit price · "month" = one whole month, which
  // starts on `buyStartDate` and expires exactly one month later.

  // Form: Pay Debt

  // Print Confirm Modal Data
  const [printConfirmData, setPrintConfirmData] = useState<{
    student: Student;
    amount: number;
    description: string;
    settledReg: boolean;
    seances: number;
    /** "month" = a whole month was bought, not a handful of séances */
    plan: SubscriptionPlan;
    /** monthly purchase: the day the month stops being valid */
    expiryDate?: string;
    moduleLabel: string;
    unitPrice: number;
    grossTotal: number;
    netTotal: number;
    discountLabel: string;
    rest: number;
  } | null>(null);

  // Print payments over a period (same flow as the teacher report)
  const [isPrintPayOpen, setIsPrintPayOpen] = useState(false);
  const [printPayStart, setPrintPayStart] = useState("");
  const [printPayEnd, setPrintPayEnd] = useState("");

  // Form: Assign subscription/coursework (the class search lives in the picker)
  // Per-module reduction: subscription id -> { type, value }
  // "Réduction groupée": one reduction applied at once to every ticked module

  // Active overlay actions index
  const [overlayStudentId, setOverlayStudentId] = useState<string | null>(null);

  /** « Dettes & frais » d'un élève : la liste, la saisie et l'encaissement. */
  const [chargeStudent, setChargeStudent] = useState<{
    student: Student;
    tab: "list" | "pay";
  } | null>(null);
  /** la saisie seule, ouverte en un clic depuis la carte d'un élève */
  const [chargeFormStudent, setChargeFormStudent] = useState<Student | null>(null);
  /**
   * L'ENCAISSEMENT DES FRAIS D'INSCRIPTION, ouvert depuis l'alerte de sa carte.
   *
   * L'alerte se « réglait » d'un simple « marquer comme réglés » : rien
   * n'entrait en caisse, rien n'apparaissait dans l'historique de l'élève, et
   * un versement partiel était impossible. Elle ouvre désormais un vrai
   * encaissement — tout, ou une partie — et ne disparaît que lorsqu'il ne reste
   * plus rien à payer.
   */
  const [feeStudent, setFeeStudent] = useState<Student | null>(null);

  // Scanner state
  const [scanRfidInput, setScanRfidInput] = useState("");
  const [scanResult, setScanResult] = useState<{
    ok: boolean;
    studentName?: string;
    /** séances left on the inscription the badge was matched to */
    remaining?: number;
    consumed?: boolean;
    msg?: string;
  } | null>(null);

  // Tab state in Details modal
  const [detailsTab, setDetailsTab] = useState<"personal" | "subs" | "payments" | "attendance">("personal");

  // Details modal filters — transactions per module; presences per module and
  // per date (by month or custom period)
  const [txModuleFilter, setTxModuleFilter] = useState<string>("all");
  const [attModuleFilter, setAttModuleFilter] = useState<string>("all");
  const [attDateMode, setAttDateMode] = useState<"all" | "month" | "range">("all");
  const [attMonth, setAttMonth] = useState("");
  const [attStart, setAttStart] = useState("");
  const [attEnd, setAttEnd] = useState("");
  const [attKindFilter, setAttKindFilter] = useState<"all" | "present" | "absent" | "cancelled">(
    "all",
  );
  /**
   * DEUX FAÇONS DE LIRE LES MÊMES SÉANCES, parce que les deux questions se
   * posent : « où en est-il, cours par cours ? » — la lecture par emploi du
   * temps, celle qui s'ouvre en premier — et « que s'est-il passé tel jour ? »
   * — le journal, chronologique, où chaque ligne se corrige et se supprime.
   */
  const [attView, setAttView] = useState<"emploi" | "journal">("emploi");

  // Correcting one presence / removing one billed absence
  // ---- correcting a payment straight from the history ----------------------
  const [payEdit, setPayEdit] = useState<Payment | null>(null);
  const [payAmount, setPayAmount] = useState(0);
  const [payMonth, setPayMonth] = useState("M1");
  const [payNote, setPayNote] = useState("");
  const [payBusy, setPayBusy] = useState(false);

  const [editingAtt, setEditingAtt] = useState<AttendanceRecord | null>(null);
  const [deletingAtt, setDeletingAtt] = useState<AttendanceRecord | null>(null);
  const [deletingPen, setDeletingPen] = useState<AbsencePenalty | null>(null);
  const [attEditStatus, setAttEditStatus] = useState<AttendanceStatus>("present");
  const [attEditDate, setAttEditDate] = useState("");
  const [attEditAmount, setAttEditAmount] = useState<number>(0);
  const [attBusy, setAttBusy] = useState(false);

  // The selected student is a snapshot: re-sync it after every store change
  // (scan, purchase) so the detail view never shows stale data.
  useEffect(() => {
    if (!selectedStudent) return;
    const fresh = students.find((s) => s.id === selectedStudent.id);
    if (fresh && fresh !== selectedStudent) setSelectedStudent(fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students]);

  /**
   * Les modules d'un élève, pour les filtres de sa fiche.
   *
   * On lit son HISTORIQUE, pas ses seules inscriptions du jour : un emploi du
   * temps supprimé (ou qu'il a quitté) l'a désinscrit, mais ses présences, ses
   * paiements et ses dettes de ce cours-là sont toujours affichés en dessous.
   * Sans ce module dans la liste déroulante, ils devenaient infiltrables.
   */
  const getStudentModuleOptions = (stu: Student) => {
    const map = new Map<string, string>();
    studentSubscriptionHistory(db, stu).forEach((subId) => {
      const sub = subscriptions.find((s) => s.id === subId);
      const sess = sub ? sessions.find((se) => se.id === sub.sessionId) : undefined;
      if (!sess) return;
      const mod = modules.find((m) => m.id === sess.moduleId);
      if (mod) map.set(mod.id, mod.name);
    });
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  };

  // Helpers
  const getModuleLabel = (subId: string) => {
    const sub = subscriptions.find((s) => s.id === subId);
    if (!sub) {
      const cw = coursework.find((c) => c.id === subId);
      if (cw) return `Stage: ${cw.name}`;
      return "Abonnement inconnu";
    }
    const s = sessions.find((se) => se.id === sub.sessionId);
    if (!s) return "Séance inconnue";
    const mod = modules.find((m) => m.id === s.moduleId)?.name ?? "Module";
    const cls = classes.find((c) => c.id === s.classId);
    if (!cls) return mod;
    const level = cls.coursLevel || cls.formationLevel || "";
    const cat = classCategories.find((c) => c.id === cls.categoryId)?.name ?? "";

    const classNameClean = cls.name || "";

    const parts: string[] = [];
    if (classNameClean) parts.push(classNameClean);
    if (level) parts.push(level);
    if (cat) parts.push(cat);

    return `${mod} (${parts.join(" - ")})`;
  };

  /** The timing an inscription was taken on — the créneau ticked when the
   *  student was enrolled: group, days, hours, salle and teacher. */
  const getTimingLabel = (subId: string) => {
    const sub = subscriptions.find((s) => s.id === subId);
    const s = sub ? sessions.find((se) => se.id === sub.sessionId) : undefined;
    if (!s) return "";
    const t = teachers.find((te) => te.id === s.teacherId);
    return [
      groups.find((g) => g.id === s.groupId)?.name,
      `${formatDays(s.days) || "—"} · ${s.startTime}-${s.endTime}`,
      salles.find((sl) => sl.id === s.salleId)?.name,
      t ? `${t.firstName} ${t.lastName}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };

  /** Expiry info for every formation enrollment of the student (dates only exist for formations). */
  const getFormationExpiries = (stu: Student) =>
    stu.subscriptionIds.flatMap((subId) => {
      const dates = stu.subscriptionDates?.[subId];
      if (!dates?.expiryDate) return [];
      return [
        {
          subId,
          label: getModuleLabel(subId),
          startDate: dates.startDate,
          expiryDate: dates.expiryDate,
          daysLeft: daysUntil(dates.expiryDate),
        },
      ];
    });

  /** Money left across every emploi du temps — his soldes added up. */
  const remainingFor = (student: Student) =>
    cardSummaries.get(student.id)?.remaining ?? 0;
  const debtFor = (student: Student) => cardSummaries.get(student.id)?.debt ?? 0;
  const chargeDebtFor = (student: Student) => cardSummaries.get(student.id)?.chargeDebt ?? 0;

  /** How many séances his soldes still cover — what the WhatsApp templates
   *  speak in (they count séances, not dinars). */
  const seancesLeftFor = (student: Student) => cardSummaries.get(student.id)?.seancesLeft ?? 0;

  /** At least one emploi du temps whose solde no longer covers two séances —
   *  the alert reception relaunches families on. */
  const isSoonToRunOut = (student: Student) => cardSummaries.get(student.id)?.soon ?? false;

  // Filter students based on queries
  const getFilteredStudents = () => {
    return students.filter((s) => {
      // One box: name, phone, e-mail — or the registration number ("12" finds
      // 00012), which is how the desk actually looks a student up.
      const matchesSearch =
        studentMatches(db, s, searchQuery) ||
        s.email.toLowerCase().includes(searchQuery.trim().toLowerCase());

      if (!matchesSearch) return false;

      // « En dette » se lit comme la famille l'entend : la scolarité ET les
      // frais divers. Un élève qui ne doit qu'un livre reste un élève à qui il
      // faut réclamer quelque chose.
      if (filterType === "debt")
        return debtFor(s) > 0 || (s.registrationDue ?? 0) > 0 || chargeDebtFor(s) > 0;
      if (filterType === "paid")
        return debtFor(s) === 0 && (s.registrationDue ?? 0) === 0 && chargeDebtFor(s) === 0;
      if (filterType === "free") return s.isFree;
      if (filterType === "soon") return isSoonToRunOut(s);

      return true;
    });
  };

  /**
   * L'historique des paiements est corrigeable : un montant mal tapé se
   * modifie, un encaissement saisi deux fois se supprime — et le solde de
   * l'emploi du temps comme la caisse suivent exactement le mouvement.
   */
  const openPayEdit = (p: Payment) => {
    setPayEdit(p);
    setPayAmount(p.amountPaid);
    setPayMonth(p.monthCode || "M1");
    setPayNote(p.description ?? "");
  };

  const savePayEdit = async () => {
    if (!payEdit) return;
    setPayBusy(true);
    const res = await updateStudentPayment(payEdit.id, {
      amount: payAmount,
      monthCode: payMonth,
      description: payNote,
    });
    setPayBusy(false);
    setPayEdit(null);
    if (!res.ok) alert("Le paiement n'a pas pu être modifié.");
  };

  const removePayment = async (p: Payment) => {
    if (
      !confirm(
        `Supprimer ce paiement de ${formatDA(p.amountPaid)} ?\nLe solde de l'emploi du temps sera repris d'autant et la caisse suivra.`,
      )
    )
      return;
    setPayBusy(true);
    const res = await deleteStudentPayment(p.id);
    setPayBusy(false);
    if (!res.ok) alert("Le paiement n'a pas pu être supprimé.");
  };

  /**
   * RÉIMPRIMER LE REÇU D'UN VERSEMENT.
   *
   * La famille repart avec un papier au moment de l'encaissement, mais elle le
   * perd, ou l'école en veut un double pour son classeur. Le reçu se rejoue
   * donc depuis la ligne elle-même, sur le MÊME modèle que celui du guichet.
   */
  const printPaymentReceipt = (p: Payment) => {
    try {
      printHtmlDocument(paymentReceiptHtml(db, { payment: p, language }));
    } catch {
      addToast({
        type: "danger",
        title: "Impression impossible",
        message: "Ce versement ne porte sur aucun élève connu.",
      });
    }
  };

  const openSoldManager = (stu: Student) => {
    setSoldStudent(stu);
    setOverlayStudentId(null);
  };

  /** Les frais de l'élève — livres, tenues, sorties, avances de l'école. */
  const openCharges = (stu: Student, tab: "list" | "pay" = "list") => {
    setChargeStudent({ student: stu, tab });
    setOverlayStudentId(null);
  };

  const openChargeForm = (stu: Student) => {
    setChargeFormStudent(stu);
    setOverlayStudentId(null);
  };

  const handleDelete = (id: string) => {
    if (confirm("Êtes-vous sûr de vouloir supprimer cet étudiant ?")) {
      deleteFrom("students", id);
      void deleteRoleUser(id);
      setOverlayStudentId(null);
    }
  };

  /** Ouvre l'encaissement des frais d'inscription depuis l'alerte de la carte. */
  const openRegistrationFee = (student: Student) => {
    if (!student.registrationDue) return;
    setFeeStudent(student);
    setOverlayStudentId(null);
  };

  // ---- Correcting the presence history ---------------------------------------
  // A presence carries money (it debited the séance), so editing/removing one
  // has to move the balance back by the same amount — both live in a server-side
  // RPC (update_attendance / cancel_attendance) for that reason.
  const openEditAtt = (att: AttendanceRecord) => {
    setEditingAtt(att);
    setAttEditStatus(att.status);
    setAttEditDate(att.timestamp.substring(0, 16));
    setAttEditAmount(att.amountDeducted);
  };

  const closeAttModals = () => {
    setEditingAtt(null);
    setDeletingAtt(null);
    setDeletingPen(null);
    setAttBusy(false);
  };

  /** `datetime-local` value -> ISO. The list renders the raw timestamp, so the
   *  edit box works on the very same string (what you see is what you edit). */
  const dtInputToIso = (value: string) =>
    value.length === 16 ? `${value}:00.000Z` : new Date(value).toISOString();

  const handleUpdateAtt = async () => {
    if (!editingAtt || !attEditDate) return;
    setAttBusy(true);
    const res = await updateAttendance(editingAtt.id, {
      status: attEditStatus,
      occurredAt: dtInputToIso(attEditDate),
      amount: Math.max(0, Math.round(attEditAmount || 0)),
    });
    setAttBusy(false);
    if (!res.ok) {
      addToast({
        type: "danger",
        title: "Modification impossible",
        message:
          res.messageKey === "attendance.duplicateDay"
            ? "Une présence existe déjà pour cet élève sur ce créneau à cette date."
            : "La présence n'a pas pu être modifiée.",
      });
      return;
    }
    addToast({
      type: "success",
      title: "Présence modifiée",
      message: `Prix de la séance retenu pour la part enseignant : ${res.cost ?? 0} DA.`,
    });
    closeAttModals();
  };

  const handleDeleteAtt = async () => {
    if (!deletingAtt) return;
    setAttBusy(true);
    const res = await cancelAttendance(deletingAtt.id);
    setAttBusy(false);
    if (!res.ok) {
      addToast({ type: "danger", title: "Suppression impossible", message: "La présence n'a pas pu être supprimée." });
      return;
    }
    addToast({
      type: "success",
      title: "Présence supprimée",
      message: (res.refunded ?? 0) > 0
        ? `1 séance recréditée — ${res.remaining ?? 0} séance(s) restante(s).`
        : "Présence supprimée (aucune séance à recréditer).",
    });
    closeAttModals();
  };

  const handleDeletePenalty = async () => {
    if (!deletingPen) return;
    setAttBusy(true);
    const res = await deleteAbsencePenalty(deletingPen.id);
    setAttBusy(false);
    if (!res.ok) {
      addToast({ type: "danger", title: "Suppression impossible", message: "L'absence n'a pas pu être supprimée." });
      return;
    }
    addToast({
      type: "success",
      title: "Absence supprimée",
      message: `${res.refunded ?? 0} DA remboursés sur la facturation d'absence.`,
    });
    closeAttModals();
  };

  const handleScanCard = async () => {
    if (!scanRfidInput) return;
    const res = await scanCard(scanRfidInput);
    const matchedStu = students.find((s) => s.rfid === scanRfidInput || s.id === scanRfidInput);

    // Voice verdict (good / low / expired) once the check-in RPC answered.
    const speechCase = speechCaseForScan(res);
    if (speechCase) {
      speakMessage(speechCase, matchedStu ? `${matchedStu.firstName} ${matchedStu.lastName}` : "", language);
    }

    if (res.ok && matchedStu) {
      const seance = res.moduleName
        ? ` — ${res.moduleName}${res.groupName ? ` (${res.groupName})` : ""}${res.sessionStart ? ` (${res.sessionStart} - ${res.sessionEnd})` : ""}`
        : "";
      // Attended another group of the same cours: allowed, billed normally.
      const substitution = res.otherGroup
        ? ` Rattrapage sur le groupe ${res.groupName ?? "suivi"}${res.ownGroupName ? ` (inscrit en ${res.ownGroupName})` : ""}.`
        : "";
      setScanResult({
        ok: true,
        studentName: `${matchedStu.firstName} ${matchedStu.lastName}`,
        remaining: res.remaining,
        consumed: (res.cost ?? 0) > 0,
        msg: (res.messageKey === "scan.alreadyPresent"
          ? "Élève déjà marqué présent pour cette séance aujourd'hui (aucune séance décomptée)."
          : res.outOfSeances
          ? `Présence enregistrée${seance} — ATTENTION: aucune séance restante, à régulariser à la réception.`
          : res.messageKey === "scan.successLate"
          ? `Présence enregistrée (en retard)${seance}.`
          : `Présence validée — 1 séance décomptée${seance}.`) + substitution,
      });
    } else {
      const failureMsgs: Record<string, string> = {
        "scan.noSession": "Aucune séance programmée à cette heure.",
        "scan.noSessionToday": "Aucune séance de son niveau/module aujourd'hui.",
        "scan.noSessionNow": "Ce n'est pas l'heure de la séance de cet élève.",
        "scan.tooEarly": `Trop tôt — la séance n'a pas encore commencé.${res.nextStart ? ` Prochaine séance à ${res.nextStart}.` : ""}`,
        "scan.sessionEnded": "Séance déjà terminée — scan refusé, l'élève reste absent.",
        "scan.subscriptionExpired": "Abonnement EXPIRÉ pour ce module — carte refusée.",
        "scan.notEligible": "La séance en cours est d'un autre niveau ou d'un module non affecté à cet élève.",
        "scan.cooldown": "Déjà enregistré sur cette séance — passage ignoré (moins de 30 min depuis le dernier scan sur ce créneau).",
        "scan.notFound": "Carte introuvable.",
        "scan.error": "Erreur lors du scan — réessayez.",
      };
      setScanResult({
        ok: false,
        studentName: matchedStu ? `${matchedStu.firstName} ${matchedStu.lastName}` : "Étudiant inconnu",
        msg: failureMsgs[res.messageKey] ?? "Carte introuvable.",
      });
    }
    setScanRfidInput("");
  };

  /** « Modifier » ouvre LA fiche élève — exactement l'écran de création, déjà
   *  rempli : identité, cas, emplois du temps, soldes et compte du portail. */
  const openEdit = (stu: Student) => {
    setEditStudent(stu);
    setOverlayStudentId(null);
  };

  const openDetails = (stu: Student) => {
    setSelectedStudent(stu);
    setDetailsTab("personal");
    setTxModuleFilter("all");
    setAttModuleFilter("all");
    setAttDateMode("all");
    setAttMonth("");
    setAttStart("");
    setAttEnd("");
    setIsDetailsOpen(true);
    setOverlayStudentId(null);
  };

  /** Ouvre l'envoi WhatsApp pour un élève. Les deux numéros (élève et parent
   *  rattaché) sont toujours proposés ; `focus` détermine celui coché d'emblée,
   *  pour pouvoir prévenir les deux en une fois sans rouvrir la fenêtre. */
  const openWhatsApp = (stu: Student, focus: "student" | "parent") => {
    const parent = parents.find((p) => p.id === stu.parentId);
    const studentName = `${stu.firstName} ${stu.lastName}`;

    const recipients: WhatsAppRecipient[] = [
      { id: `student-${stu.id}`, name: studentName, phone: stu.phone, role: "student" },
    ];
    if (parent) {
      recipients.push({
        id: `parent-${parent.id}`,
        name: `${parent.firstName} ${parent.lastName}`,
        phone: parent.phone,
        role: "parent",
      });
    }

    setWaTarget({
      recipients,
      students: [
        {
          id: stu.id,
          name: studentName,
          remainingSeances: seancesLeftFor(stu),
          debt: debtFor(stu),
          registrationDue: stu.registrationDue,
        },
      ],
      defaultRecipientIds: [
        focus === "parent" && parent ? `parent-${parent.id}` : `student-${stu.id}`,
      ],
    });
    setOverlayStudentId(null);
  };

  /** Alertes de séances en lot : notification dans l'application pour tous, plus
   *  un WhatsApp personnalisé par élève — au parent rattaché s'il en a un,
   *  sinon à l'élève lui-même. */
  const handleSendLowBalanceAlerts = async () => {
    const selected = selectedAlertStudentIds
      .map((id) => students.find((s) => s.id === id))
      .filter((s): s is Student => Boolean(s));
    if (selected.length === 0) return;

    setSendingAlerts(true);

    const nowIso = new Date().toISOString();
    selected.forEach((stu) => {
      push("notifications", {
        id: uid("ntf"),
        parentId: stu.parentId ?? "",
        title: "Alerte : solde bientôt épuisé",
        description: `Rappel de paiement: ${stu.firstName} ${stu.lastName} n'a plus que ${formatDA(remainingFor(stu))} de solde (${seancesLeftFor(stu)} séance(s) couverte(s)). Merci de recharger à la réception pour éviter toute interruption.`,
        date: nowIso,
        read: false,
        auto: false,
      });
    });

    const msgLang = language === "ar" ? "ar" : "fr";
    // Même résolution destinataire + modèle que l'alerte automatique du scan
    // (lib/whatsapp/alert) : le parent rattaché s'il est joignable, sinon
    // l'élève. `low: true` — ce bouton EST l'alerte « séances bientôt épuisées »,
    // qui exige un modèle approuvé par Meta (message proactif).
    const waRecipients = selected.flatMap((stu) => {
      const parent = parents.find((p) => p.id === stu.parentId);
      const payload = buildBalanceAlert({
        student: {
          ...stu,
          remainingSeances: seancesLeftFor(stu),
          debt: debtFor(stu),
        },
        parent,
        school,
        lang: msgLang,
        low: true,
      });
      return payload ? [payload] : [];
    });

    if (waRecipients.length === 0) {
      setSendingAlerts(false);
      setIsAlertLowBalanceOpen(false);
      addToast({
        type: "warning",
        title: "Alertes enregistrées",
        message: `${selected.length} notification(s) créée(s) dans l'application, mais aucun numéro exploitable pour un envoi WhatsApp.`,
      });
      return;
    }

    // Mode démo : les notifications internes sont bien créées, mais aucun
    // message ne part — il n'y a pas de passerelle WhatsApp branchée.
    addToast({
      type: "info",
      title: "WhatsApp désactivé en mode démo",
      message: `${selected.length} notification(s) créée(s) dans l'application. ${waRecipients.length} destinataire(s) auraient été contactés par WhatsApp.`,
    });
    setIsAlertLowBalanceOpen(false);
    setSendingAlerts(false);
  };

  const openPrintPayments = (stu: Student) => {
    setSelectedStudent(stu);
    setPrintPayStart("");
    setPrintPayEnd("");
    setIsPrintPayOpen(true);
    setOverlayStudentId(null);
  };

  const handlePrintPayments = () => {
    if (!selectedStudent) return;
    printHtmlDocument(
      buildStudentPaymentsReport({
        student: selectedStudent,
        school,
        lang: language,
        startDate: printPayStart,
        endDate: printPayEnd,
        payments,
        enrollments,
        subscriptions,
        sessions,
        classes,
        modules,
        groups,
        parents,
      }),
    );
    setIsPrintPayOpen(false);
  };

  /** Stages ("coursework") are not timings of a class: they are sold whole, so
   *  they keep their own flat list next to the class picker. */
  const handlePrintStudent = (stu: Student) => {
    const studentPays = studentPayments(db, stu.id);
    const studentEnr = studentEnrollments(db, stu.id);
    const parentObj = parents.find((p) => p.id === stu.parentId);

    // Get detailed subscriptions
    const subDetails = stu.subscriptionIds.map((subId) => {
      const sub = subscriptions.find((s) => s.id === subId);
      const sess = sub ? sessions.find((se) => se.id === sub.sessionId) : null;
      const cl = sess ? classes.find((c) => c.id === sess.classId) : null;
      const mod = sess ? modules.find((m) => m.id === sess.moduleId) : null;
      const t = sess ? teachers.find((te) => te.id === sess.teacherId) : null;
      const gr = sess ? groups.find((g) => g.id === sess.groupId) : null;
      const sa = sess ? salles.find((sl) => sl.id === sess.salleId) : null;

      const daysMapping: Record<string, string> = {
        sunday: "Dimanche",
        monday: "Lundi",
        tuesday: "Mardi",
        wednesday: "Mercredi",
        thursday: "Jeudi",
        friday: "Vendredi",
        saturday: "Samedi",
      };

      const daysText = sess ? sess.days.map(d => daysMapping[d] || d).join(", ") : "-";
      const schedule = sess ? `${daysText} (${sess.startTime} - ${sess.endTime})` : "-";

      return {
        moduleName: mod?.name ?? "-",
        className: cl?.name ?? "-",
        teacherName: t ? `${t.firstName} ${t.lastName}` : "-",
        groupName: gr?.name ?? "-",
        salleName: sa?.name ?? "-",
        // Le tarif que la famille paie RÉELLEMENT sur cet emploi du temps :
        // réduction cochée dessus et « école seule » comprises.
        price: studentListPrice(stu, sub),
        schedule,
      };
    });

    // Get attendance records
    const studentAttendance = attendance.filter((a) => a.studentId === stu.id);
    // Automatic weekly-absence charges (shown in the presence table too).
    const studentPenalties = absencePenalties.filter((p) => p.studentId === stu.id);

    // Financial + séance totals
    const totalPaid = studentPays.reduce((sum, p) => sum + p.amountPaid, 0);
    const totalSeancesBought = studentPays.reduce((sum, p) => sum + p.seancesPurchased, 0);
    const totalRemaining = studentEnr.reduce((sum, e) => sum + remainingSeances(e), 0);
    const totalConsumed = studentEnr.reduce((sum, e) => sum + e.consumedSeances, 0);
    const currentDebt = studentDebt(db, stu.id);

    const formatDate = (dateStr: string) => {
      if (!dateStr) return "";
      const d = new Date(dateStr);
      return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
    };

    const formatDateTime = (dateStr: string) => {
      if (!dateStr) return "";
      const d = new Date(dateStr);
      return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }) + " à " + d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    };

    const logoHtml = school.logo
      ? `<img src="${school.logo}" alt="logo" class="school-logo" />`
      : `<div class="school-logo-fallback">🏫</div>`;

    const html = `
      <html>
        <head>
          <title>Fiche Étudiant - ${stu.firstName} ${stu.lastName}</title>
          <style>
            @media print {
              body { padding: 0; margin: 0; background: #fff; color: #000; font-size: 11px; }
              .no-print { display: none; }
              .page-break { page-break-before: always; }
            }
            * { box-sizing: border-box; }
            body { font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; padding: 25px; color: #1e1b4b; background-color: #faf9ff; }
            
            /* Letterhead Header */
            .letterhead { display: flex; justify-content: space-between; align-items: stretch; border: 1px solid #e8e6f4; background: #fff; padding: 15px; border-radius: 12px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
            .school-identity { display: flex; align-items: center; gap: 15px; }
            .school-logo, .school-logo-fallback { width: 65px; height: 65px; border-radius: 12px; object-fit: cover; }
            .school-logo-fallback { background: #f5f3ff; border: 1px solid #ddd; display: flex; align-items: center; justify-content: center; font-size: 2.2em; }
            .school-details h2 { margin: 0; font-size: 1.4em; color: #7c3aed; font-weight: 800; }
            .school-details p { margin: 2px 0; font-size: 0.85em; color: #5c567a; }
            
            .school-tax-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; border-left: 2px solid #7c3aed; padding-left: 15px; align-items: center; }
            .tax-item { font-size: 0.78em; color: #5c567a; }
            .tax-item strong { color: #1e1b4b; font-family: monospace; }
            
            /* Document title banner */
            .doc-title-banner { background: linear-gradient(135deg, #7c3aed 0%, #5b21b6 100%); color: #fff; padding: 15px; border-radius: 12px; margin-bottom: 20px; text-align: center; }
            .doc-title-banner h1 { margin: 0; font-size: 1.5em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; }
            .doc-title-banner p { margin: 5px 0 0; font-size: 0.9em; opacity: 0.9; }

            /* Grid Layout of Frames */
            .frames-grid { display: grid; grid-template-columns: 1fr; gap: 20px; }
            .frame { border: 1px solid #e8e6f4; border-top: 4px solid #7c3aed; background: #fff; padding: 16px; border-radius: 12px; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
            .frame-info { border-top-color: #3b82f6; }
            .frame-success { border-top-color: #22c55e; }
            .frame h3 { margin: 0 0 12px; font-size: 1.05em; color: #1e1b4b; border-bottom: 1px dashed #e8e6f4; padding-bottom: 6px; }
            
            /* Tables styled inside frames */
            table { width: 100%; border-collapse: collapse; margin-top: 5px; font-size: 0.9em; }
            th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid #f1f0fb; }
            th { background-color: #fcfbff; font-weight: 700; color: #5c567a; font-size: 0.8em; text-transform: uppercase; letter-spacing: 0.3px; }
            tr:last-child td { border-bottom: 0; }
            
            /* Badges */
            .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.75em; font-weight: bold; text-align: center; }
            .badge-primary { background-color: #f5f3ff; color: #7c3aed; }
            .badge-success { background-color: #dcfce7; color: #15803d; }
            .badge-danger { background-color: #fee2e2; color: #b91c1c; }
            .badge-warning { background-color: #fef9c3; color: #854d0e; }
            
            /* Account Card */
            .summary-card { background: #fdfcff; border: 2px solid #7c3aed; border-radius: 12px; padding: 15px; margin-top: 20px; }
            .summary-line { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #f1f0fb; font-size: 0.95em; }
            .summary-line:last-child { border-bottom: 0; padding-bottom: 0; }
            .balance-box { display: flex; justify-content: space-between; border-radius: 10px; padding: 12px; margin-top: 10px; font-size: 1.15em; font-weight: 800; }
            .balance-positive { background: #f0fdf4; border: 2px solid #22c55e; color: #15803d; }
            .balance-negative { background: #fdf2f2; border: 2px solid #ef4444; color: #b91c1c; }
            
            /* Signatures block */
            .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 40px; }
            .signature-block { border: 1px dashed #c0b6e9; border-radius: 10px; background: #fff; padding: 15px; height: 100px; display: flex; flex-direction: column; justify-content: space-between; }
            .signature-label { font-size: 0.8em; font-weight: bold; text-transform: uppercase; color: #5c567a; text-align: center; }
            
            .meta-text { text-align: center; font-size: 0.75em; color: #999; margin-top: 30px; font-style: italic; }
          </style>
        </head>
        <body>
          <!-- School Letterhead -->
          <div class="letterhead">
            <div class="school-identity">
              ${logoHtml}
              <div class="school-details">
                <h2>${school.name}</h2>
                <p>${school.description}</p>
                <p>📍 ${school.address} | 📞 ${school.phone}</p>
                <p>✉️ ${school.email}</p>
              </div>
            </div>
            <div class="school-tax-grid">
              <div class="tax-item">NIF: <strong>${school.nif || "-"}</strong></div>
              <div class="tax-item">NIS: <strong>${school.nis || "-"}</strong></div>
              <div class="tax-item">RC: <strong>${school.registreCommerce || "-"}</strong></div>
              <div class="tax-item">Art. Fiscal: <strong>${school.articleFiscal || "-"}</strong></div>
            </div>
          </div>

          <!-- Document Title -->
          <div class="doc-title-banner">
            <h1>Dossier & Relevé de Compte Élève</h1>
            <p>Date d'édition : <strong>${new Date().toLocaleDateString("fr-DZ")}</strong></p>
          </div>

          <!-- Student Profile Frame -->
          <div class="frame frame-info" style="margin-bottom: 20px;">
            <h3>Informations Personnelles de l'Élève</h3>
            <table style="margin-top:0;">
              <tr>
                <td style="width:15%; font-weight:bold; color:#5c567a;">Nom Complet :</td>
                <td style="width:35%; font-weight:bold; font-size:1.1em;">${stu.lastName} ${stu.firstName}</td>
                <td style="width:15%; font-weight:bold; color:#5c567a;">ID Unique / RFID :</td>
                <td style="width:35%; font-family:monospace;">${stu.id} / ${stu.rfid || "-"}</td>
              </tr>
              <tr>
                <td style="font-weight:bold; color:#5c567a;">Date de Naiss. :</td>
                <td>${formatDate(stu.birthDate)}</td>
                <td style="font-weight:bold; color:#5c567a;">Téléphone Élève :</td>
                <td style="font-family:monospace;">${[stu.phone, stu.phone2].filter(Boolean).join(" / ") || "-"}</td>
              </tr>
              <tr>
                <td style="font-weight:bold; color:#5c567a;">Parent / Tuteur :</td>
                <td>${parentObj ? `${parentObj.lastName} ${parentObj.firstName}` : "-"}</td>
                <td style="font-weight:bold; color:#5c567a;">Tél Parent :</td>
                <td style="font-family:monospace;">${parentObj ? parentObj.phone : "-"}</td>
              </tr>
              <tr>
                <td style="font-weight:bold; color:#5c567a;">Statut Spécial :</td>
                <td colspan="3">
                  <span class="badge ${stu.isFree ? "badge-warning" : "badge-success"}">
                    ${stu.isFree ? "Bénéficiaire (Accès Gratuit)" : "Standard (Payant)"}
                  </span>
                </td>
              </tr>
            </table>
          </div>

          <div class="frames-grid">
            
            <!-- Courses Subscriptions Frame -->
            <div class="frame">
              <h3>Abonnements Académiques Actifs</h3>
              <table>
                <thead>
                  <tr>
                    <th>Module (Classe)</th>
                    <th>Enseignant</th>
                    <th>Groupe & Salle</th>
                    <th style="text-align:right;">Tarif Séance</th>
                    <th>Horaires & Planification</th>
                  </tr>
                </thead>
                <tbody>
                  ${subDetails.length === 0 
                    ? `<tr><td colspan="5" style="text-align:center; font-style:italic; color:#999;">Aucune inscription active.</td></tr>`
                    : subDetails.map(sub => `
                        <tr>
                          <td style="font-weight:bold;">${sub.moduleName} (${sub.className})</td>
                          <td>${sub.teacherName}</td>
                          <td>${sub.groupName} <span style="font-size:0.85em; color:#888;">(Salle ${sub.salleName})</span></td>
                          <td style="text-align:right; font-weight:bold;">${stu.isFree ? 0 : sub.price} DA</td>
                          <td style="font-size:0.85em; color:#5c567a;">${sub.schedule}</td>
                        </tr>
                      `).join("")
                  }
                </tbody>
              </table>
            </div>

            <!-- Attendance History Frame -->
            <div class="frame">
              <h3>Historique Récent des Présences (Scans)</h3>
              <table>
                <thead>
                  <tr>
                    <th>Date & Heure</th>
                    <th>Cours / Séance</th>
                    <th style="text-align:center;">Statut</th>
                    <th style="text-align:right;">Déduction</th>
                  </tr>
                </thead>
                <tbody>
                  ${(() => {
                    const fmtDay = (d: string) => d.split("-").reverse().join("/");
                    const presenceRows = [
                      ...studentAttendance.map((a) => {
                        const sess = sessions.find(s => s.id === a.sessionId);
                        const mod = sess ? modules.find(m => m.id === sess.moduleId)?.name : "";
                        const cls = sess ? classes.find(c => c.id === sess.classId)?.name : "";
                        return {
                          sort: new Date(a.timestamp).getTime(),
                          html: `
                          <tr>
                            <td>${formatDateTime(a.timestamp)}</td>
                            <td style="font-weight:bold;">${mod} <span style="font-size:0.85em; font-weight:normal; color:#888;">(${cls})</span></td>
                            <td style="text-align:center;">
                              <span class="badge ${a.status === "present" ? "badge-success" : "badge-warning"}">
                                ${a.status === "present" ? "Présent" : "En Retard"}
                              </span>
                            </td>
                            <td style="text-align:right; font-weight:bold; color:#b91c1c;">-${formatDA(a.amountDeducted)}</td>
                          </tr>`,
                        };
                      }),
                      ...studentPenalties.map((p) => {
                        const mod = modules.find(m => m.id === p.moduleId)?.name ?? "";
                        return {
                          sort: new Date(`${p.periodEnd}T12:00:00`).getTime(),
                          html: `
                          <tr>
                            <td>${fmtDay(p.periodStart)} → ${fmtDay(p.periodEnd)}</td>
                            <td style="font-weight:bold;">${mod} <span style="font-size:0.85em; font-weight:normal; color:#888;">(Absence semaine)</span></td>
                            <td style="text-align:center;">
                              <span class="badge badge-warning" style="background:#fee2e2; color:#b91c1c;">Absent</span>
                            </td>
                            <td style="text-align:right; font-weight:bold; color:#b91c1c;">-${formatDA(p.amount)}</td>
                          </tr>`,
                        };
                      }),
                    ].sort((a, b) => b.sort - a.sort);
                    return presenceRows.length === 0
                      ? `<tr><td colspan="4" style="text-align:center; font-style:italic; color:#999;">Aucune présence scannée.</td></tr>`
                      : presenceRows.slice(0, 8).map(r => r.html).join("");
                  })()}
                </tbody>
              </table>
            </div>

            <!-- Payments Frame -->
            <div class="frame">
              <h3>Historique des Paiements (Séances achetées & règlements)</h3>
              <table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Désignation</th>
                    <th style="text-align:center;">Séances</th>
                    <th style="text-align:right;">Net</th>
                    <th style="text-align:right;">Payé</th>
                    <th style="text-align:right;">Reste</th>
                  </tr>
                </thead>
                <tbody>
                  ${studentPays.length === 0
                    ? `<tr><td colspan="6" style="text-align:center; font-style:italic; color:#999;">Aucun paiement sur ce compte.</td></tr>`
                    : studentPays.slice(0, 10).map(p => `
                        <tr>
                          <td>${formatDate(p.date)}</td>
                          <td>${p.description ?? (p.type === "debt_payment" ? "Règlement de dette" : "Paiement de séances")}</td>
                          <td style="text-align:center;">${p.seancesPurchased || "—"}</td>
                          <td style="text-align:right;">${p.netTotal ? `${formatDA(p.netTotal)}` : "—"}</td>
                          <td style="text-align:right; font-weight:bold; color:#15803d;">${formatDA(p.amountPaid)}</td>
                          <td style="text-align:right; font-weight:bold; color:${p.rest > 0 ? "#b91c1c" : "#5c567a"};">${formatDA(p.rest)}</td>
                        </tr>
                      `).join("")
                  }
                </tbody>
              </table>
            </div>

          </div>

          <!-- Séances + debt summary -->
          <div class="summary-card">
            <h3 style="margin-top:0; border-bottom:1px solid #7c3aed; padding-bottom:6px; color:#7c3aed;">Situation des Séances de l'Élève</h3>
            <div class="summary-line">
              <span>Séances achetées (cumul) :</span>
              <strong>${totalSeancesBought}</strong>
            </div>
            <div class="summary-line">
              <span>Séances consommées :</span>
              <strong style="color:#b91c1c;">${totalConsumed}</strong>
            </div>
            <div class="summary-line">
              <span>Total versé :</span>
              <strong style="color:#15803d;">${formatDA(totalPaid)}</strong>
            </div>
            ${stu.registrationDue !== undefined && stu.registrationDue > 0
              ? `
                <div class="summary-line" style="color:#b91c1c;">
                  <span>Frais d'inscription annuels restants :</span>
                  <strong>-${formatDA(stu.registrationDue)}</strong>
                </div>
              `
              : ""
            }
            ${currentDebt > 0
              ? `
                <div class="summary-line" style="color:#b91c1c;">
                  <span>Dette (reste à payer) :</span>
                  <strong>${formatDA(currentDebt)}</strong>
                </div>
              `
              : ""
            }

            <div class="balance-box ${totalRemaining > 0 ? "balance-positive" : "balance-negative"}">
              <span>SÉANCES RESTANTES :</span>
              <span>${totalRemaining}</span>
            </div>
          </div>

          <!-- Signature blocks -->
          <div class="signatures">
            <div class="signature-block">
              <span class="signature-label">Signature de l'Élève / Parent</span>
            </div>
            <div class="signature-block">
              <span class="signature-label">Le Secrétariat / Caisse</span>
            </div>
          </div>

          <div class="meta-text">
            Fiche éditée par le système centralisé de l'école ${school.name} le ${new Date().toLocaleString("fr-DZ")}
          </div>
        </body>
      </html>
    `;
    printHtmlDocument(html);
  };

  /** The modules a student is enrolled in, with the price actually charged
   *  (per-module reduction applied) — printed on the payment receipt. */
  const getStudentEnrollmentRows = (stu: Student) =>
    stu.subscriptionIds.flatMap((subId) => {
      const sub = subscriptions.find((s) => s.id === subId);
      if (!sub) {
        const cw = coursework.find((c) => c.id === subId);
        return cw
          ? [{
              module: `Stage: ${cw.name}`,
              classLabel: "-",
              group: "-",
              teacher: teachers.find((t) => t.id === cw.teacherId)
                ? `${teachers.find((t) => t.id === cw.teacherId)!.firstName} ${teachers.find((t) => t.id === cw.teacherId)!.lastName}`
                : "-",
              basePrice: cw.total,
              netPrice: cw.total,
              discountLabel: "",
              unit: "total",
            }]
          : [];
      }
      const sess = sessions.find((se) => se.id === sub.sessionId);
      if (!sess) return [];
      const cls = classes.find((c) => c.id === sess.classId);
      const lvl = cls ? (cls.type === "cours" ? cls.coursLevel : cls.formationLevel) : undefined;
      const t = teachers.find((te) => te.id === sess.teacherId);
      const isFormation = cls?.type === "formation";
      const basePrice = isFormation ? sub.levelPrice ?? 0 : sub.pricePerSession;
      const disc = stu.subscriptionDiscounts?.[subId];
      return [{
        module: modules.find((m) => m.id === sess.moduleId)?.name ?? "Module",
        classLabel: cls ? (lvl ? `${cls.name} (${lvl})` : cls.name) : "-",
        group: groups.find((g) => g.id === sess.groupId)?.name ?? "-",
        teacher: t ? `${t.firstName} ${t.lastName}` : "-",
        basePrice,
        netPrice: netPriceFor(basePrice, disc),
        discountLabel: disc && disc.value > 0
          ? disc.type === "percent" ? `-${disc.value}%` : `-${formatDA(disc.value)}`
          : "",
        unit: isFormation ? `${sub.periodMonths ?? 0} mois` : "séance",
      }];
    });

  /** Receipt for one séance purchase. */
  const handlePrintInvoice = (receipt: NonNullable<typeof printConfirmData>) => {
    const { student: stu, amount, description: desc, seances, moduleLabel, plan, expiryDate } = receipt;
    const isMonthReceipt = plan === "month";
    // Get fresh values from useData store
    const state = useData.getState();
    const updatedStu = state.students.find((s) => s.id === stu.id) || stu;

    const invoiceNum = `REC-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
    const portalPassword = studentCredentials.find((c) => c.studentId === stu.id)?.password ?? "";
    const enrollmentRows = getStudentEnrollmentRows(updatedStu);
    const remainingAfter = totalRemainingSeances(state, stu.id);
    const debtAfter = studentDebt(state, stu.id);

    const logoHtml = school.logo
      ? `<img src="${school.logo}" alt="logo" class="school-logo" />`
      : `<div class="school-logo-fallback">🏫</div>`;

    const html = `
      <html>
        <head>
          <title>Reçu de Paiement - ${invoiceNum}</title>
          <style>
            @media print {
              body { padding: 0; margin: 0; background: #fff; color: #000; font-size: 11px; }
              .no-print { display: none; }
            }
            * { box-sizing: border-box; }
            body { font-family: 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; padding: 20px; color: #1e1b4b; background-color: #faf9ff; max-width: 600px; margin: 0 auto; }
            
            /* Letterhead Header */
            .letterhead { display: flex; justify-content: space-between; align-items: stretch; border: 1px solid #e8e6f4; background: #fff; padding: 12px; border-radius: 12px; margin-bottom: 15px; box-shadow: 0 1px 3px rgba(0,0,0,0.02); }
            .school-identity { display: flex; align-items: center; gap: 12px; }
            .school-logo, .school-logo-fallback { width: 50px; height: 50px; border-radius: 10px; object-fit: cover; }
            .school-logo-fallback { background: #f5f3ff; border: 1px solid #ddd; display: flex; align-items: center; justify-content: center; font-size: 1.8em; }
            .school-details h2 { margin: 0; font-size: 1.2em; color: #7c3aed; font-weight: 800; }
            .school-details p { margin: 1px 0; font-size: 0.8em; color: #5c567a; }
            
            .school-tax-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; border-left: 2px solid #7c3aed; padding-left: 12px; align-items: center; }
            .tax-item { font-size: 0.72em; color: #5c567a; }
            .tax-item strong { color: #1e1b4b; font-family: monospace; }
            
            /* Document title banner */
            .doc-title-banner { background: linear-gradient(135deg, #7c3aed 0%, #5b21b6 100%); color: #fff; padding: 10px; border-radius: 10px; margin-bottom: 15px; text-align: center; }
            .doc-title-banner h1 { margin: 0; font-size: 1.15em; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; }

            /* Compact Side-by-Side Information Grid */
            .info-grid {
              display: grid;
              grid-template-columns: 1fr 1fr;
              gap: 15px;
              border: 1px solid #e8e6f4;
              border-top: 4px solid #7c3aed;
              background: #fff;
              padding: 12px;
              border-radius: 12px;
              box-shadow: 0 1px 3px rgba(0,0,0,0.02);
              margin-bottom: 15px;
            }
            .info-column {
              display: flex;
              flex-direction: column;
              gap: 6px;
            }
            .info-item {
              display: flex;
              justify-content: space-between;
              border-bottom: 1px dashed #f1f0fb;
              padding-bottom: 4px;
              font-size: 0.85em;
            }
            .info-item:last-child {
              border-bottom: 0;
              padding-bottom: 0;
            }
            .info-label {
              font-weight: bold;
              color: #5c567a;
            }
            .info-value {
              font-weight: bold;
              color: #1e1b4b;
              text-align: right;
            }
            
            /* Portal credentials block */
            .credentials { border: 1px solid #e8e6f4; border-top: 4px solid #3b82f6; background: #fff; border-radius: 12px; padding: 12px; margin-bottom: 15px; }
            .credentials h3 { margin: 0 0 8px; font-size: 0.9em; color: #1e40af; border-bottom: 1px dashed #e8e6f4; padding-bottom: 5px; }
            .cred-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 15px; }
            .cred-note { margin-top: 8px; font-size: 0.68em; color: #92400e; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 5px 8px; }

            /* Modules table */
            .modules-card { border: 1px solid #e8e6f4; border-top: 4px solid #7c3aed; background: #fff; border-radius: 12px; padding: 12px; margin-bottom: 15px; }
            .modules-card h3 { margin: 0 0 8px; font-size: 0.9em; color: #7c3aed; border-bottom: 1px dashed #e8e6f4; padding-bottom: 5px; }
            table.modules { width: 100%; border-collapse: collapse; font-size: 0.78em; }
            table.modules th { background: #fcfbff; color: #5c567a; text-transform: uppercase; font-size: 0.9em; letter-spacing: 0.3px; text-align: left; padding: 6px 8px; border-bottom: 1px solid #f1f0fb; }
            table.modules td { padding: 6px 8px; border-bottom: 1px solid #f1f0fb; }
            table.modules tr:last-child td { border-bottom: 0; }
            .num { text-align: right; font-family: monospace; font-weight: 700; }
            .strike { text-decoration: line-through; color: #9ca3af; font-weight: 400; }
            .cut { color: #b91c1c; font-weight: 700; }

            /* Payment Synthesis Card */
            .synthesis-card { background: #fdfcff; border: 2px solid #7c3aed; border-radius: 12px; padding: 14px; margin-top: 15px; }
            .synthesis-line { display: flex; justify-content: space-between; padding: 6px 0; border-bottom: 1px solid #f1f0fb; font-size: 0.9em; }
            .synthesis-line:last-child { border-bottom: 0; padding-bottom: 0; }
            .amount-box { display: flex; justify-content: space-between; background: #f0fdf4; border: 2px solid #22c55e; color: #15803d; border-radius: 8px; padding: 10px; margin-top: 8px; font-size: 1.15em; font-weight: 800; }
            
            /* Signatures block */
            .signatures { display: grid; grid-template-columns: 1fr 1fr; gap: 30px; margin-top: 25px; }
            .signature-block { border: 1px dashed #c0b6e9; border-radius: 10px; background: #fff; padding: 10px; height: 75px; display: flex; flex-direction: column; justify-content: space-between; }
            .signature-label { font-size: 0.75em; font-weight: bold; text-transform: uppercase; color: #5c567a; text-align: center; }
            
            .meta-text { text-align: center; font-size: 0.7em; color: #999; margin-top: 20px; font-style: italic; }
          </style>
        </head>
        <body>
          <!-- School Letterhead -->
          <div class="letterhead">
            <div class="school-identity">
              ${logoHtml}
              <div class="school-details">
                <h2>${school.name}</h2>
                <p>${school.description}</p>
                <p>📍 ${school.address} | 📞 ${school.phone}</p>
              </div>
            </div>
            <div class="school-tax-grid">
              <div class="tax-item">NIF: <strong>${school.nif || "-"}</strong></div>
              <div class="tax-item">NIS: <strong>${school.nis || "-"}</strong></div>
              <div class="tax-item">RC: <strong>${school.registreCommerce || "-"}</strong></div>
              <div class="tax-item">Art. Fiscal: <strong>${school.articleFiscal || "-"}</strong></div>
            </div>
          </div>

          <!-- Document Title -->
          <div class="doc-title-banner">
            <h1>Reçu de Versement</h1>
          </div>

          <!-- Compact Information Grid (Left & Right columns) -->
          <div class="info-grid">
            <!-- Left Column -->
            <div class="info-column">
              <div class="info-item">
                <span class="info-label">Élève :</span>
                <span class="info-value" style="color: #7c3aed;">${stu.lastName} ${stu.firstName}</span>
              </div>
              <div class="info-item">
                <span class="info-label">RFID :</span>
                <span class="info-value" style="font-family: monospace;">${stu.rfid || "-"}</span>
              </div>
              <div class="info-item">
                <span class="info-label">Date :</span>
                <span class="info-value">${new Date().toLocaleString("fr-DZ")}</span>
              </div>
            </div>
            
            <!-- Right Column -->
            <div class="info-column">
              <div class="info-item">
                <span class="info-label">Reçu N° :</span>
                <span class="info-value" style="font-family: monospace; color: #7c3aed;">${invoiceNum}</span>
              </div>
              <div class="info-item">
                <span class="info-label">Opération :</span>
                <span class="info-value">${
                  isMonthReceipt
                    ? `Abonnement mensuel — ${seances} séance(s)`
                    : `Paiement de ${seances} séance(s)`
                }</span>
              </div>
              ${
                isMonthReceipt
                  ? `<div class="info-item">
                <span class="info-label">Valable jusqu'au :</span>
                <span class="info-value">${formatDateFr(expiryDate)}</span>
              </div>`
                  : ""
              }
              <div class="info-item">
                <span class="info-label">Désignation :</span>
                <span class="info-value">${desc}</span>
              </div>
            </div>
          </div>

          <!-- Portal account (login the family uses on the app) -->
          <div class="credentials">
            <h3>🔐 Compte de l'Élève (Espace en ligne)</h3>
            <div class="cred-grid">
              <div class="info-item">
                <span class="info-label">Email / Identifiant :</span>
                <span class="info-value" style="font-family: monospace;">${stu.email || "-"}</span>
              </div>
              <div class="info-item">
                <span class="info-label">Mot de passe :</span>
                <span class="info-value" style="font-family: monospace; letter-spacing: 0.5px;">${
                  portalPassword || "— (non enregistré)"
                }</span>
              </div>
            </div>
            <div class="cred-note">
              ⚠️ Document confidentiel — remettre en main propre au parent / à l'élève.
              ${portalPassword ? "Le mot de passe peut être modifié à tout moment depuis l'espace personnel." : "Le mot de passe n'a pas été enregistré à la création : réinitialisez-le depuis la fiche de l'élève pour le faire apparaître ici."}
            </div>
          </div>

          <!-- Modules the student is subscribed to -->
          <div class="modules-card">
            <h3>📚 Modules Souscrits (${enrollmentRows.length})</h3>
            ${
              enrollmentRows.length === 0
                ? `<p style="font-size:0.78em; color:#999; font-style:italic; margin:6px 0 0;">Aucun module souscrit pour le moment.</p>`
                : `<table class="modules">
              <thead>
                <tr>
                  <th>Module</th>
                  <th>Classe / Niveau</th>
                  <th>Groupe</th>
                  <th>Enseignant</th>
                  <th class="num">Tarif</th>
                </tr>
              </thead>
              <tbody>
                ${enrollmentRows
                  .map(
                    (e) => `
                <tr>
                  <td style="font-weight:bold; color:#1e1b4b;">${e.module}</td>
                  <td>${e.classLabel}</td>
                  <td>${e.group}</td>
                  <td>${e.teacher}</td>
                  <td class="num">
                    ${
                      e.discountLabel
                        ? `<span class="strike">${e.basePrice}</span> ${formatDA(e.netPrice)}<br/><span class="cut" style="font-size:0.85em;">${e.discountLabel}</span>`
                        : `${formatDA(e.netPrice)}`
                    }
                    <br/><span style="font-weight:400; color:#9ca3af; font-size:0.85em;">/ ${e.unit}</span>
                  </td>
                </tr>`,
                  )
                  .join("")}
              </tbody>
            </table>`
            }
          </div>

          <!-- Payment Synthesis Card -->
          <div class="synthesis-card">
            <h3 style="margin-top:0; border-bottom:1px dashed #7c3aed; padding-bottom:6px; color:#7c3aed; font-size: 0.95em;">Détail du Paiement</h3>
            <div class="synthesis-line">
              <span>Module :</span>
              <strong>${moduleLabel}</strong>
            </div>
            <div class="synthesis-line">
              <span>Séances payées :</span>
              <strong>${seances} × ${formatDA(receipt.unitPrice)} = ${formatDA(receipt.grossTotal)}</strong>
            </div>
            ${receipt.discountLabel
              ? `
                <div class="synthesis-line" style="color: #b45309;">
                  <span>Remise :</span>
                  <strong>${receipt.discountLabel}</strong>
                </div>
              `
              : ""
            }
            <div class="synthesis-line">
              <span>Net à payer :</span>
              <strong style="color: #1e1b4b;">${formatDA(receipt.netTotal)}</strong>
            </div>
            <div class="synthesis-line">
              <span>Reste à payer :</span>
              <strong style="color: ${receipt.rest > 0 ? "#b91c1c" : "#15803d"};">${formatDA(receipt.rest)}</strong>
            </div>
            <div class="synthesis-line">
              <span>Séances restantes (tous modules) :</span>
              <strong>${remainingAfter}</strong>
            </div>
            ${debtAfter > 0
              ? `
                <div class="synthesis-line" style="color: #b91c1c;">
                  <span>Dette totale du compte :</span>
                  <strong>${formatDA(debtAfter)}</strong>
                </div>
              `
              : ""
            }

            <div class="amount-box">
              <span>MONTANT REÇU :</span>
              <span>${formatDA(amount)}</span>
            </div>
          </div>

          <!-- Signature blocks -->
          <div class="signatures">
            <div class="signature-block">
              <span class="signature-label">Le Parent / Élève</span>
            </div>
            <div class="signature-block">
              <span class="signature-label">La Caisse / Direction</span>
            </div>
          </div>

          <div class="meta-text">
            Reçu généré par le système centralisé de l'école ${school.name}
          </div>
        </body>
      </html>
    `;
    printHtmlDocument(html);
  };

  // Les chiffres du bandeau et des filtres : comptés une fois par rendu.
  const debtStudents = students.filter(
    (s) => debtFor(s) > 0 || (s.registrationDue ?? 0) > 0 || chargeDebtFor(s) > 0,
  );
  const debtAmount = debtStudents.reduce(
    (t, s) => t + debtFor(s) + (s.registrationDue ?? 0) + chargeDebtFor(s),
    0,
  );
  const lowStudents = students.filter(isSoonToRunOut);
  const freeCount = students.filter((s) => s.isFree).length;
  const filterChips: { value: typeof filterType; label: string; count: number; tone: string }[] = [
    { value: "all", label: "Tous", count: students.length, tone: "primary" },
    { value: "debt", label: "En dette", count: debtStudents.length, tone: "danger" },
    { value: "soon", label: "Solde faible", count: lowStudents.length, tone: "warning" },
    { value: "paid", label: "À jour", count: students.length - debtStudents.length, tone: "success" },
    { value: "free", label: "Cas spéciaux", count: freeCount, tone: "primary" },
  ];
  // Le filtrage est bon marché (une seule passe sur les élèves, test O(1) par
  // élève). Le coût qui gelait l'écran était le RENDU de milliers de cartes :
  // on ne peint donc que la fenêtre courante.
  const shownStudents = getFilteredStudents();
  const windowedStudents = shownStudents.slice(0, visibleCount);

  return (
    <div>
      {/* ---- en-tête : la page, ses chiffres, ses actions ------------------ */}
      <div className="relative mb-5 overflow-hidden rounded-3xl bg-gradient-primary p-5 text-white card-shadow sm:p-6">
        <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-white/10" />
        <div className="pointer-events-none absolute -bottom-24 right-32 h-44 w-44 rounded-full bg-white/5" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/20 ring-1 ring-white/30">
              <GraduationCap className="h-6 w-6" />
            </span>
            <div>
              <h1 className="text-xl font-black md:text-2xl">Étudiants</h1>
              <p className="text-sm text-white/75">Inscriptions, soldes et suivi des élèves</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => {
                setSelectedAlertStudentIds(lowStudents.map((s) => s.id));
                setIsAlertLowBalanceOpen(true);
              }}
              className="relative flex h-10 items-center gap-2 rounded-xl bg-white/15 px-3.5 text-sm font-semibold ring-1 ring-white/25 transition-colors hover:bg-white/25"
            >
              <Bell className="h-4 w-4" /> Alertes soldes
              {lowStudents.length > 0 && (
                <span className="pulse-glow absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white ring-2 ring-white/40">
                  {lowStudents.length}
                </span>
              )}
            </button>
            {can("situation") && (
              <button
                onClick={() => setSituationOpen(true)}
                className="flex h-10 items-center gap-2 rounded-xl bg-white/15 px-3.5 text-sm font-semibold ring-1 ring-white/25 transition-colors hover:bg-white/25"
              >
                <Search className="h-4 w-4" /> Situation d&apos;un élève
              </button>
            )}
            {can("scan") && (
              <button
                onClick={() => setIsScanOpen(true)}
                className="flex h-10 items-center gap-2 rounded-xl bg-white/15 px-3.5 text-sm font-semibold ring-1 ring-white/25 transition-colors hover:bg-white/25"
              >
                <Scan className="h-4 w-4" /> Scanner RFID
              </button>
            )}
            {can("create") && (
              <button
                onClick={() => setIsCreateOpen(true)}
                className="flex h-10 items-center gap-2 rounded-xl bg-white px-4 text-sm font-bold text-primary shadow-sm transition-transform hover:-translate-y-0.5"
              >
                <Plus className="h-4 w-4" /> Nouvel élève
              </button>
            )}
          </div>
        </div>

        {/* Les quatre chiffres que la réception regarde en premier. */}
        <div className="relative mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[
            { label: "Élèves", value: String(students.length), icon: Users },
            {
              label: "En dette",
              value: String(debtStudents.length),
              sub: debtAmount > 0 ? formatDA(debtAmount) : undefined,
              icon: AlertTriangle,
            },
            { label: "Solde faible", value: String(lowStudents.length), icon: Bell },
            { label: "Cas spéciaux", value: String(freeCount), icon: Gift },
          ].map((k) => (
            <div key={k.label} className="rounded-2xl bg-white/12 p-3 ring-1 ring-white/20 backdrop-blur-sm">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-white/70">
                <k.icon className="h-3.5 w-3.5" /> {k.label}
              </span>
              <span className="mt-1 flex items-baseline gap-2">
                <strong className="text-2xl font-black leading-none">{k.value}</strong>
                {k.sub && <span className="truncate font-mono text-[11px] text-white/80">{k.sub}</span>}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ---- recherche + filtres ------------------------------------------- */}
      <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-line bg-surface p-2.5 shadow-sm lg:flex-row lg:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input
            value={searchQuery}
            onChange={(e) => { setSearchQuery(e.target.value); setVisibleCount(STUDENT_WINDOW); }}
            placeholder="N° d'inscription (00001), nom, téléphone ou email…"
            className="border-transparent bg-canvas pl-9"
          />
        </div>
        <div className="flex gap-1 overflow-x-auto rounded-xl bg-canvas p-1">
          {filterChips.map((f) => {
            const on = filterType === f.value;
            return (
              <button
                key={f.value}
                onClick={() => { setFilterType(f.value); setVisibleCount(STUDENT_WINDOW); }}
                className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                  on ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"
                }`}
              >
                {f.label}
                <span
                  className={`min-w-5 rounded-full px-1.5 py-px text-center text-[10px] font-bold ${
                    on
                      ? f.tone === "danger"
                        ? "bg-danger text-white"
                        : f.tone === "warning"
                          ? "bg-warning text-white"
                          : f.tone === "success"
                            ? "bg-success text-white"
                            : "bg-primary text-white"
                      : "bg-muted/15 text-muted"
                  }`}
                >
                  {f.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ---- LES DETTES QUE L'ÉCOLE A AVANCÉES ---------------------------
          Elles ne sont plus signalées sur la paie de l'enseignant : lui a été
          réglé, et il n'a rien à réclamer. C'est l'ÉLÈVE qui doit cet argent à
          l'école, donc c'est ici que l'alerte vit, tant que personne ne l'a
          remboursée. */}
      {(() => {
        const advances = schoolAdvancedRows(db);
        if (advances.length === 0) return null;
        const total = advances.reduce((s, r) => s + r.remaining, 0);
        return (
          <Card className="mb-6 border-2 border-danger/40">
            <CardBody>
              <div className="flex items-start gap-3">
                <div className="rounded-xl bg-danger/15 p-2.5 text-danger pulse-glow">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <button
                    type="button"
                    aria-expanded={openAlerts.advances}
                    onClick={() => setOpenAlerts((o) => ({ ...o, advances: !o.advances }))}
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                  >
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
                      <ChevronDown className={`h-4 w-4 transition-transform ${openAlerts.advances ? "rotate-180" : ""}`} />
                      Dettes avancées par l&apos;école ({advances.length})
                    </h3>
                    <span className="flex items-center gap-2">
                      <Badge tone="danger" className="font-mono text-[11px]">
                        {formatDA(total)} à récupérer
                      </Badge>
                      <span className="text-[10px] font-semibold text-muted">
                        {openAlerts.advances ? "Masquer" : "Voir tout"}
                      </span>
                    </span>
                  </button>
                  {openAlerts.advances && (<>
                  <p className="mt-0.5 text-xs text-muted">
                    L&apos;école a réglé à la place de ces familles pour ne pas faire attendre
                    l&apos;enseignant. Cet argent est sorti de la caisse sans jamais y entrer : il
                    reste à récupérer auprès de l&apos;élève. Chaque avance est portée à son compte
                    comme un frais — <strong className="text-ink">« Rembourser »</strong>{" "}
                    l&apos;encaisse, en totalité ou en partie, et la ligne disparaît d&apos;ici
                    quand elle est soldée.
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {advances.map((a) => (
                      <div
                        key={a.paymentId}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/5 px-3 py-1.5 text-xs"
                      >
                        <span className="min-w-0">
                          <span className="font-mono text-[10px] text-muted">
                            {a.registrationNumber}
                          </span>{" "}
                          <strong className="text-ink">{a.studentName}</strong>
                          <span className="text-muted">
                            {" "}
                            — {a.label} · {a.monthCode}
                            {a.phone ? ` · ${a.phone}` : ""}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <span className="text-[10px] text-muted">{formatDateFr(a.date)}</span>
                          <Badge tone="danger" className="font-mono text-[10px]">
                            {formatDA(a.remaining)}
                            {a.remaining < a.amount ? ` sur ${formatDA(a.amount)}` : ""}
                          </Badge>
                          {a.stillOwed > 0 && (
                            <Badge tone="warning" className="font-mono text-[10px]">
                              doit encore {formatDA(a.stillOwed)} de scolarité
                            </Badge>
                          )}
                          {(() => {
                            const stu = students.find((x) => x.id === a.studentId);
                            if (!stu || !a.chargeId) return null;
                            return (
                              <button
                                onClick={() => openCharges(stu, "pay")}
                                title="Encaisser le remboursement de cette avance"
                                className="flex h-7 items-center gap-1 rounded-lg bg-danger px-2 text-[10px] font-bold text-white hover:bg-danger/80"
                              >
                                <Wallet className="h-3 w-3" /> Rembourser
                              </button>
                            );
                          })()}
                        </span>
                      </div>
                    ))}
                  </div>
                  </>)}
                </div>
              </div>
            </CardBody>
          </Card>
        );
      })()}

      {/* Formation expiry alerts */}
      {(() => {
        const alerts = students
          .flatMap((stu) =>
            getFormationExpiries(stu)
              .filter((f) => f.daysLeft <= EXPIRY_WARNING_DAYS)
              .map((f) => ({ stu, ...f })),
          )
          .sort((a, b) => a.daysLeft - b.daysLeft);
        if (alerts.length === 0) return null;
        return (
          <Card className="mb-6">
            <CardBody>
              <div className="flex items-start gap-3">
                <div className="rounded-xl bg-warning/15 p-2.5 text-warning">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div className="flex-1">
                  <button
                    type="button"
                    aria-expanded={openAlerts.expiry}
                    onClick={() => setOpenAlerts((o) => ({ ...o, expiry: !o.expiry }))}
                    className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
                  >
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink">
                      <ChevronDown className={`h-4 w-4 transition-transform ${openAlerts.expiry ? "rotate-180" : ""}`} />
                      Alertes d&apos;expiration des formations ({alerts.length})
                    </h3>
                    <span className="text-[10px] font-semibold text-muted">
                      {openAlerts.expiry ? "Masquer" : "Voir tout"}
                    </span>
                  </button>
                  {openAlerts.expiry && (<>
                  <p className="mt-0.5 text-xs text-muted">
                    Formations expirées ou qui expirent dans les {EXPIRY_WARNING_DAYS} prochains jours.
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {alerts.map((a) => (
                      <div
                        key={`${a.stu.id}-${a.subId}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs bg-canvas/40 border border-line rounded-lg px-3 py-1.5"
                      >
                        <span>
                          <strong className="text-ink">
                            {a.stu.firstName} {a.stu.lastName}
                          </strong>
                          <span className="text-muted"> — {a.label}</span>
                        </span>
                        <Badge tone={a.daysLeft < 0 ? "danger" : "warning"} className="text-[10px]">
                          {a.daysLeft < 0
                            ? `Expirée le ${formatDateFr(a.expiryDate)}`
                            : a.daysLeft === 0
                              ? "Expire aujourd'hui"
                              : `Expire dans ${a.daysLeft} j (${formatDateFr(a.expiryDate)})`}
                        </Badge>
                      </div>
                    ))}
                  </div>
                  </>)}
                </div>
              </div>
            </CardBody>
          </Card>
        );
      })()}

      {/* Students list */}
      {shownStudents.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-line bg-surface px-6 py-14 text-center">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-50 text-primary">
            <Users className="h-6 w-6" />
          </span>
          <strong className="text-sm text-ink">Aucun élève ne correspond</strong>
          <span className="mt-1 text-xs text-muted">Modifiez la recherche ou choisissez un autre filtre.</span>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {windowedStudents.map((stu) => {
          const isOverlaid = overlayStudentId === stu.id;
          const debt = debtFor(stu);
          /** ses frais hors scolarité, avances de l'école comprises */
          const chargeDue = chargeDebtFor(stu);
          const feeDue = positiveMoney(stu.registrationDue ?? 0);
          const number = registrationNumberOf(db, stu);
          const caseLabel = studentCaseLabel(stu);
          const owes = debt > 0 || chargeDue > 0 || feeDue > 0;
          const low = !owes && isSoonToRunOut(stu);
          const state = owes
            ? { label: "En dette", cls: "bg-danger/12 text-danger", bar: "bg-gradient-danger" }
            : low
              ? { label: "Solde faible", cls: "bg-warning/15 text-warning", bar: "bg-gradient-warning" }
              : { label: "À jour", cls: "bg-success/12 text-success", bar: "bg-gradient-success" };
          const initials = `${stu.firstName?.[0] ?? ""}${stu.lastName?.[0] ?? ""}`.toUpperCase();
          const parent = parents.find((p) => p.id === stu.parentId);

          return (
            <div
              key={stu.id}
              className={`group relative flex flex-col overflow-hidden rounded-2xl border bg-surface shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md ${
                owes ? "border-danger/40" : "border-line"
              }`}
            >
              <span className={`h-1 w-full ${state.bar}`} />

              {/* Toutes les actions, regroupées : ouvertes par « ⋯ » au-dessus de la carte. */}
              {isOverlaid && (
                <div className="absolute inset-0 z-20 flex flex-col bg-surface/97 backdrop-blur-sm">
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-primary text-[10px] font-black text-white">
                        {initials}
                      </span>
                      <span className="truncate text-xs font-black text-ink">
                        {stu.firstName} {stu.lastName}
                      </span>
                    </span>
                    <button
                      onClick={() => setOverlayStudentId(null)}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-primary-50 hover:text-ink"
                      title="Fermer"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                    {/* ONE money action: the soldes of every emploi du temps
                        are consulted, alerted on and recharged from here. */}
                    {can("pay") && (
                      <button
                        onClick={() => openSoldManager(stu)}
                        className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-white shadow-sm transition hover:brightness-110 ${
                          debt > 0 ? "bg-gradient-danger" : "bg-gradient-primary"
                        }`}
                      >
                        <Wallet className="h-4 w-4 shrink-0" />
                        <span className="min-w-0">
                          <span className="block text-[12px] font-bold">Payer &amp; recharger les soldes</span>
                          <span className="block text-[10px] text-white/80">
                            {debt > 0
                              ? `Dette de ${formatDA(debt)} à régler`
                              : "Soldes par emploi du temps, mois par mois"}
                          </span>
                        </span>
                      </button>
                    )}

                    {/* LA DETTE QUI N'EST PAS DE LA SCOLARITÉ — un livre, une
                        tenue, une sortie, un transport, ou ce que l'école a
                        avancé de sa caisse. On la crée ici, et on l'encaisse
                        au même endroit. */}
                    {can("charges") && (
                      <ActionGroup label="Dettes & frais divers">
                        <ActionTile icon={Plus} label="Nouveau frais" onClick={() => openChargeForm(stu)} />
                        <ActionTile
                          icon={Receipt}
                          label={chargeDue > 0 ? formatDA(chargeDue) : "Ses frais"}
                          tone={chargeDue > 0 ? "danger" : undefined}
                          onClick={() => openCharges(stu, chargeDue > 0 ? "pay" : "list")}
                        />
                      </ActionGroup>
                    )}

                    <ActionGroup label="Fiche élève">
                      {can("view") && <ActionTile icon={Eye} label="Détails" onClick={() => openDetails(stu)} />}
                      {can("edit") && <ActionTile icon={Edit} label="Modifier" onClick={() => openEdit(stu)} />}
                      {can("print_file") && (
                        <ActionTile icon={Printer} label="Imprimer fiche" onClick={() => handlePrintStudent(stu)} />
                      )}
                      {can("print_payments") && (
                        <ActionTile icon={Printer} label="Paiements" onClick={() => openPrintPayments(stu)} />
                      )}
                    </ActionGroup>

                    {/* Envoi WhatsApp — l'action de relance la plus fréquente
                        sur une fiche en dette. */}
                    {can("whatsapp") && (
                      <ActionGroup label="Contact WhatsApp">
                        <ActionTile
                          icon={MessageCircle}
                          label="Élève"
                          tone="whatsapp"
                          disabled={!isSendablePhone(stu.phone)}
                          title={
                            isSendablePhone(stu.phone)
                              ? "Envoyer un message WhatsApp à l'élève"
                              : "Aucun numéro exploitable pour cet élève"
                          }
                          onClick={() => openWhatsApp(stu, "student")}
                        />
                        <ActionTile
                          icon={MessageCircle}
                          label="Parent"
                          tone="whatsapp"
                          disabled={!isSendablePhone(parent?.phone)}
                          title={
                            !parent
                              ? "Aucun parent rattaché à cet élève"
                              : isSendablePhone(parent.phone)
                                ? `Envoyer un message WhatsApp à ${parent.firstName} ${parent.lastName}`
                                : "Le parent rattaché n'a pas de numéro exploitable"
                          }
                          onClick={() => openWhatsApp(stu, "parent")}
                        />
                      </ActionGroup>
                    )}

                    {can("delete") && (
                      <button
                        onClick={() => handleDelete(stu.id)}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-danger/40 py-2 text-[11px] font-bold text-danger transition-colors hover:bg-danger hover:text-white"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Supprimer l&apos;élève
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex flex-1 flex-col gap-3 p-4">
                {/* ---- qui ---- */}
                <div className="flex items-start gap-3">
                  <button
                    type="button"
                    onClick={() => openDetails(stu)}
                    title="Voir la fiche de l'élève"
                    className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-primary text-sm font-black text-white shadow-sm transition-transform hover:scale-105"
                  >
                    {initials || <User className="h-5 w-5" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => openDetails(stu)}
                      className="block max-w-full truncate text-start text-[15px] font-black text-ink transition-colors hover:text-primary"
                    >
                      {stu.firstName} {stu.lastName}
                    </button>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted">
                      <span className="rounded-md bg-primary-50 px-1.5 font-mono font-bold text-primary">
                        N° {number}
                      </span>
                      <span className="flex items-center gap-1">
                        <Phone className="h-3 w-3" /> {stu.phone || "—"}
                      </span>
                      {stu.phone2 && <span>· {stu.phone2}</span>}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${state.cls}`}>
                        {state.label}
                      </span>
                      {caseLabel && (
                        <Badge tone={studentCaseTone(stu)} className="text-[10px]">
                          {caseLabel}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => setOverlayStudentId(stu.id)}
                    title="Toutes les actions"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-primary-50 hover:text-ink"
                  >
                    <MoreVertical className="h-5 w-5" />
                  </button>
                </div>

                {/* ---- ce qu'il doit : le chiffre qui fait agir le guichet ---- */}
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    onClick={() => openDetails(stu)}
                    title={debt > 0 ? "Voir le détail des dettes" : "Compte à jour"}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-start transition-colors ${
                      debt > 0 ? "bg-danger/10 hover:bg-danger/15" : "bg-success/10 hover:bg-success/15"
                    }`}
                  >
                    <span>
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-muted">
                        Dette de scolarité
                      </span>
                      <strong className={`block font-mono text-lg leading-tight ${debt > 0 ? "text-danger" : "text-success"}`}>
                        {debt > 0 ? formatDA(debt) : "Aucune"}
                      </strong>
                    </span>
                    {debt > 0 ? (
                      <span className="flex items-center gap-1 text-[10px] font-bold text-danger">
                        Détail <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    ) : (
                      <CheckCircle className="h-5 w-5 text-success" />
                    )}
                  </button>

                  {/* LES FRAIS et LES FRAIS D'INSCRIPTION : des alertes à part,
                      parce qu'ils ne se règlent pas comme la scolarité. Un clic
                      ouvre directement l'encaissement. */}
                  {(chargeDue > 0 || feeDue > 0) && (
                    <div className="grid grid-cols-2 gap-1.5">
                      {chargeDue > 0 && (
                        <button
                          onClick={() => openCharges(stu, "pay")}
                          title="Régler ses frais : livres, tenues, sorties, avances de l'école…"
                          className={`rounded-xl border border-danger/30 bg-danger/5 px-2.5 py-1.5 text-start transition-colors hover:bg-danger/10 ${
                            feeDue > 0 ? "" : "col-span-2"
                          }`}
                        >
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-muted">
                            Frais divers
                          </span>
                          <strong className="flex items-center gap-1 font-mono text-[13px] text-danger">
                            <Receipt className="h-3 w-3" /> {formatDA(chargeDue)}
                          </strong>
                        </button>
                      )}
                      {feeDue > 0 && (
                        <button
                          onClick={() => openRegistrationFee(stu)}
                          title="Encaisser les frais d'inscription — en une fois ou en plusieurs"
                          className={`rounded-xl border border-danger/40 bg-danger/5 px-2.5 py-1.5 text-start transition-colors hover:bg-danger/10 ${
                            chargeDue > 0 ? "" : "col-span-2"
                          }`}
                        >
                          <span className="block text-[9px] font-bold uppercase tracking-wider text-muted">
                            Frais d&apos;inscription
                          </span>
                          <strong className="flex items-center gap-1 font-mono text-[13px] text-danger">
                            <Receipt className="h-3 w-3" /> {formatDA(feeDue)}
                          </strong>
                        </button>
                      )}
                    </div>
                  )}
                  {feeDue <= 0 && stu.registrationFeeAssessed && (
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-success">
                      <CheckCircle className="h-3 w-3" /> Frais d&apos;inscription payés
                    </span>
                  )}
                </div>

                {/* ---- ses emplois du temps, un par ligne ---- */}
                <div className="mt-auto">
                  <span className="mb-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-muted">
                    <BookOpen className="h-3 w-3" /> Emplois du temps · {stu.subscriptionIds.length}
                  </span>
                  {stu.subscriptionIds.length === 0 ? (
                    <span className="block rounded-lg bg-canvas px-2.5 py-1.5 text-[11px] italic text-muted">
                      Non inscrit
                    </span>
                  ) : (
                    <div className="max-h-[86px] space-y-1 overflow-y-auto pe-0.5">
                      {stu.subscriptionIds.map((id) => {
                        const sub = subscriptions.find((x) => x.id === id);
                        const sold = cardSummaries.get(stu.id)?.sold.get(id) ?? 0;
                        const offered = isFreeSub(stu, id);
                        // La réduction se coche emploi par emploi : la pastille
                        // ne la signale que là où elle s'applique, et le solde
                        // est jugé au tarif que CET élève paie sur CET emploi.
                        const reduced = !!reductionForSub(stu, id);
                        const st = offered ? "ok" : soldStatus(sold, studentListPrice(stu, sub));
                        const dot =
                          st === "debt" ? "bg-danger" : st === "empty" || st === "low" ? "bg-warning" : "bg-success";
                        const soldCls =
                          st === "debt" ? "text-danger" : st === "empty" || st === "low" ? "text-warning" : "text-ink";
                        const month = cardSummaries.get(stu.id)?.months.get(id) ?? 1;
                        return (
                          <div
                            key={id}
                            className="flex items-center gap-2 rounded-lg bg-canvas px-2.5 py-1.5 text-[11px]"
                          >
                            <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
                            <span className="min-w-0 flex-1 truncate font-semibold text-ink">
                              {getModuleLabel(id)}
                            </span>
                            <span className="shrink-0 rounded bg-primary-50 px-1 text-[9px] font-bold text-primary">
                              M{month}
                            </span>
                            {reduced && (
                              <span className="shrink-0 rounded bg-warning/15 px-1 text-[9px] font-bold text-warning">
                                réduit
                              </span>
                            )}
                            <span className={`shrink-0 font-mono text-[11px] font-bold ${offered ? "text-success" : soldCls}`}>
                              {offered ? "offert" : formatDA(sold)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* ---- les gestes du quotidien, à un clic ---- */}
              <div className="flex items-center gap-1 border-t border-line bg-canvas/50 px-2 py-1.5">
                {can("pay") && (
                  <button
                    onClick={() => openSoldManager(stu)}
                    className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[11px] font-bold text-white shadow-sm transition hover:brightness-110 ${
                      debt > 0 ? "bg-gradient-danger" : "bg-gradient-primary"
                    }`}
                  >
                    <Wallet className="h-3.5 w-3.5" /> {debt > 0 ? "Régler" : "Payer"}
                  </button>
                )}
                {can("view") && (
                  <CardIconButton icon={Eye} title="Détails" onClick={() => openDetails(stu)} />
                )}
                {can("edit") && (
                  <CardIconButton icon={Edit} title="Modifier" onClick={() => openEdit(stu)} />
                )}
                {can("whatsapp") && (
                  <CardIconButton
                    icon={MessageCircle}
                    title={
                      isSendablePhone(stu.phone)
                        ? "WhatsApp à l'élève"
                        : "Aucun numéro exploitable pour cet élève"
                    }
                    disabled={!isSendablePhone(stu.phone)}
                    className="hover:bg-emerald-500/15 hover:text-emerald-600"
                    onClick={() => openWhatsApp(stu, "student")}
                  />
                )}
                <CardIconButton
                  icon={MoreVertical}
                  title="Toutes les actions"
                  onClick={() => setOverlayStudentId(stu.id)}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* « Afficher plus » : la liste est peinte par lots. Le total reste visible
          pour qu'on sache qu'aucun élève n'est caché. */}
      <LoadMoreSentinel
        shown={Math.min(visibleCount, shownStudents.length)}
        total={shownStudents.length}
        label="élèves"
        onVisible={() => setVisibleCount((n) => n + STUDENT_WINDOW)}
      />

      {/* Edit Modal */}
      {/* Details Modal with subdivisions */}
      <Modal open={isDetailsOpen} onClose={() => setIsDetailsOpen(false)} title="Fiche Étudiant" wide>
        {selectedStudent && (
          <div className="space-y-6">
            {/* Header brief info */}
            <div className="bg-primary-50/50 p-4 border border-line rounded-xl flex items-center justify-between">
              <div>
                <h3 className="font-bold text-lg text-ink">{selectedStudent.firstName} {selectedStudent.lastName}</h3>
                <span className="text-xs text-muted">ID: {selectedStudent.id} | Carte: {selectedStudent.rfid}</span>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {studentFullyFree(selectedStudent) ? (
                  <Badge tone="success" className="text-sm px-3 py-1">Études gratuites</Badge>
                ) : (
                  <Badge
                    tone={
                      remainingFor(selectedStudent) < 0
                        ? "danger"
                        : isSoonToRunOut(selectedStudent)
                          ? "warning"
                          : "primary"
                    }
                    className="text-sm px-3 py-1"
                  >
                    Solde total : {formatDA(remainingFor(selectedStudent))}
                  </Badge>
                )}
                {debtFor(selectedStudent) > 0 && (
                  <Badge tone="danger" className="text-sm px-3 py-1">
                    Dette: {formatDA(debtFor(selectedStudent))}
                  </Badge>
                )}
                {studentChargeDebt(db, selectedStudent.id) > 0 && (
                  <Badge tone="danger" className="gap-1 px-3 py-1 text-sm">
                    <Receipt className="h-3.5 w-3.5" /> Frais :{" "}
                    {formatDA(studentChargeDebt(db, selectedStudent.id))}
                  </Badge>
                )}
              </div>
            </div>

            {/* Navigation Tabs inside details modal */}
            <div className="flex border-b border-line gap-2">
              <button
                onClick={() => setDetailsTab("personal")}
                className={`pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                  detailsTab === "personal" ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                <User className="h-4 w-4" /> Personnel
              </button>
              <button
                onClick={() => setDetailsTab("subs")}
                className={`pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                  detailsTab === "subs" ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                <BookOpen className="h-4 w-4" /> Abonnements ({selectedStudent.subscriptionIds.length})
              </button>
              <button
                onClick={() => setDetailsTab("payments")}
                className={`pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                  detailsTab === "payments" ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                <History className="h-4 w-4" /> Paiements ({studentPayments(db, selectedStudent.id).length})
              </button>
              <button
                onClick={() => setDetailsTab("attendance")}
                className={`pb-2.5 px-4 text-xs font-semibold border-b-2 transition-colors flex items-center gap-1.5 ${
                  detailsTab === "attendance" ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                <CheckCircle className="h-4 w-4" /> Présences · Absences · Annulées (
                {attendance.filter((t) => t.studentId === selectedStudent.id).length +
                  absencePenalties.filter((p) => p.studentId === selectedStudent.id).length}
                )
              </button>
            </div>

            {/* Tab Contents */}
            <div className="min-h-[220px]">
              {detailsTab === "personal" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">Date de naissance:</span>
                    <span className="text-ink font-bold">{selectedStudent.birthDate || "-"}</span>
                  </div>
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">Téléphone:</span>
                    <span className="text-ink font-bold">{selectedStudent.phone || "-"}</span>
                  </div>
                  {/* Le second numéro — celui qu'on compose quand le premier ne
                      répond pas. Affiché à côté du premier, jamais à sa place. */}
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">
                      Deuxième téléphone:
                    </span>
                    <span className="text-ink font-bold">
                      {selectedStudent.phone2 || (
                        <span className="italic font-normal text-muted">Non renseigné</span>
                      )}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">Email de connexion:</span>
                    <span className="text-ink font-bold">{selectedStudent.email}</span>
                  </div>
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">Mot de passe de connexion:</span>
                    <span className="text-ink font-bold text-xs italic text-muted">
                      Non affiché — utilisez « Modifier » pour définir un nouveau mot de passe.
                    </span>
                  </div>
                  <div>
                    <span className="text-muted block font-semibold mb-0.5">Tuteur affecté:</span>
                    <span className="text-ink font-bold">
                      {parents.find((p) => p.id === selectedStudent.parentId)
                        ? `${parents.find((p) => p.id === selectedStudent.parentId)?.firstName} ${
                            parents.find((p) => p.id === selectedStudent.parentId)?.lastName
                          } (${parents.find((p) => p.id === selectedStudent.parentId)?.phone})`
                        : "Aucun tuteur assigné"}
                    </span>
                  </div>
                </div>
              )}

              {/* Emplois du temps — the SOLDE of each one, month by month.
                  This is where the money paid at the inscription (and every
                  recharge since) shows up: what was credited on each of the
                  emploi's own months, what the séances of that month ate, and
                  what is left. */}
              {detailsTab === "subs" && (() => {
                // Sa fiche liste TOUT son parcours : les emplois qu'il suit et
                // ceux dont il a été désinscrit — ces derniers gardent leurs
                // présences, leurs paiements et leur solde, avec la date de
                // sortie. Rien ne disparaît quand un élève quitte un groupe.
                const historyIds = studentSubscriptionHistory(db, selectedStudent);
                const leftIds = historyIds.filter(
                  (id) => !selectedStudent.subscriptionIds.includes(id),
                );
                return (
                <div className="space-y-3">
                  {historyIds.length === 0 ? (
                    <p className="text-xs text-muted italic">
                      Cet élève n&apos;est inscrit sur aucun emploi du temps.
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-canvas/40 px-3 py-2">
                        <span className="text-[11px] font-semibold text-muted">
                          {selectedStudent.subscriptionIds.length} emploi(s) du temps
                          {leftIds.length > 0 && ` · ${leftIds.length} quitté(s)`}
                        </span>
                        <div className="flex items-center gap-2">
                          <Badge
                            tone={
                              studentSoldDebt(db, selectedStudent.id) > 0 ? "danger" : "success"
                            }
                          >
                            Dette soldes :{" "}
                            {formatDA(studentSoldDebt(db, selectedStudent.id))}
                          </Badge>
                          <Button
                            size="sm"
                            onClick={() => {
                              setIsDetailsOpen(false);
                              openSoldManager(selectedStudent);
                            }}
                            className="gap-1.5"
                          >
                            <Wallet className="h-3.5 w-3.5" /> Payer &amp; recharger
                          </Button>
                        </div>
                      </div>

                      {historyIds.map((subId) => {
                        const sub = subscriptions.find((s) => s.id === subId);
                        const leftOn = unsubscribedAtOf(db, selectedStudent.id, subId);
                        const gone = !selectedStudent.subscriptionIds.includes(subId);
                        if (!sub) {
                          return (
                            <div
                              key={subId}
                              className="rounded-xl border border-line bg-surface p-3 text-xs text-muted"
                            >
                              {getModuleLabel(subId)} — tarif introuvable.
                            </div>
                          );
                        }
                        const sold = soldFor(db, selectedStudent.id, subId);
                        const st = isFreeSub(selectedStudent, subId)
                          ? "ok"
                          : soldStatus(sold, studentListPrice(selectedStudent, sub));
                        /** La réduction cochée sur CET emploi du temps — s'il y en a une. */
                        const reductionHere = caseReductionLabel(
                          reductionForSub(selectedStudent, subId),
                        );
                        const cycles = enrollmentCycles(db, selectedStudent.id, subId);
                        const current = currentCycleIndex(db, selectedStudent.id, subId);
                        return (
                          <div
                            key={subId}
                            className={`rounded-xl border p-3 ${
                              gone ? "border-dashed border-line bg-canvas/30" : "border-line bg-surface"
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0">
                                <strong className="block text-xs text-ink">
                                  {subscriptionTitleOf(db, subId)}
                                  {/* LA RÉDUCTION DE CET EMPLOI DU TEMPS : elle se
                                      coche emploi par emploi, donc elle se lit ici,
                                      sur celui qui la porte. */}
                                  {reductionHere && (
                                    <Badge tone="warning" className="ml-1 text-[9px]">
                                      Réduction · {reductionHere}
                                    </Badge>
                                  )}
                                  {/* SUPPRIMER UN EMPLOI DU TEMPS NE L'EFFACE PAS :
                                      il est archivé, et tout ce qu'il porte —
                                      présences, absences, dettes, paiements —
                                      reste lisible ici, sous son nom. */}
                                  {isArchivedSub(db, subId) && (
                                    <Badge
                                      tone="neutral"
                                      className="ml-1.5 text-[9px]"
                                      title="Emploi du temps supprimé — son historique reste consultable ici"
                                    >
                                      Emploi supprimé
                                    </Badge>
                                  )}
                                  {gone && !isArchivedSub(db, subId) && (
                                    <Badge tone="warning" className="ml-1.5 text-[9px]">
                                      Désinscrit
                                      {leftOn ? ` le ${formatDateFr(leftOn)}` : ""}
                                    </Badge>
                                  )}
                                  <span className="block text-[10px] font-normal text-muted">
                                    {getModuleLabel(subId)}
                                  </span>
                                </strong>
                                <span className="block text-[10px] text-muted">
                                  {getTimingLabel(subId)}
                                </span>
                                <span className="block text-[10px] text-muted">
                                  {cycleSizeOf(sub)} séances / mois · séance à{" "}
                                  {formatDA(sub.pricePerSession)} · mois à{" "}
                                  {formatDA(monthlyPriceOf(sub))}
                                </span>
                              </div>
                              <Badge
                                tone={
                                  st === "debt"
                                    ? "danger"
                                    : st === "empty" || st === "low"
                                      ? "warning"
                                      : "success"
                                }
                                className="font-mono"
                              >
                                Solde {formatDA(sold)}
                              </Badge>
                            </div>

                            <div className="mt-2 overflow-x-auto">
                              <table className="w-full min-w-[420px] text-[11px]">
                                <thead>
                                  <tr className="text-left text-[9px] uppercase tracking-wide text-muted">
                                    <th className="py-1">Mois</th>
                                    <th className="py-1 text-center">Séances</th>
                                    <th className="py-1 text-right">Versé</th>
                                    <th className="py-1 text-right">Consommé</th>
                                    <th className="py-1 text-right">Reste</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {cycles.map((c) => (
                                    <tr
                                      key={c.code}
                                      className={`border-t border-line/60 ${
                                        c.index === current ? "bg-primary-50/40" : ""
                                      }`}
                                    >
                                      <td className="py-1.5 font-bold text-ink">
                                        {c.code}
                                        {c.index === current && (
                                          <span className="ml-1 text-[9px] font-semibold text-primary">
                                            en cours
                                          </span>
                                        )}
                                        {c.startDate && (
                                          <span className="block text-[9px] font-normal text-muted">
                                            {formatDateFr(c.startDate)}
                                            {c.endDate ? ` → ${formatDateFr(c.endDate)}` : " → …"}
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 text-center font-mono">
                                        {c.done}/{c.size}
                                      </td>
                                      <td className="py-1.5 text-right font-mono text-success">
                                        {formatDA(c.credited)}
                                        {c.carriedIn > 0 && (
                                          <span className="block text-[9px] font-semibold text-primary">
                                            +{formatDA(c.carriedIn)} reporté
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-1.5 text-right font-mono text-muted">
                                        {formatDA(c.consumed)}
                                      </td>
                                      <td
                                        className={`py-1.5 text-right font-mono font-bold ${
                                          c.balance < 0 ? "text-danger" : "text-ink"
                                        }`}
                                      >
                                        {formatDA(c.balance)}
                                        {c.carriedOut > 0 && (
                                          <span className="block text-[9px] font-semibold text-success">
                                            {formatDA(c.carriedOut)} → M{c.index + 2}
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>

                            <div className="mt-2 flex items-center justify-between gap-2">
                              <span className="text-[10px] italic text-muted">
                                {gone
                                  ? `Historique conservé${leftOn ? ` — sorti le ${formatDateFr(leftOn)}` : ""}.`
                                  : ""}
                              </span>
                              {gone ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    void subscribeStudent({
                                      studentId: selectedStudent.id,
                                      subscriptionId: subId,
                                    });
                                  }}
                                >
                                  Réinscrire
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => {
                                    if (
                                      confirm(
                                        "Désinscrire cet élève de cet emploi du temps ?\nSes présences, ses paiements et son solde restent sur sa fiche, datés de la sortie.",
                                      )
                                    ) {
                                      void unsubscribeStudent(selectedStudent.id, subId);
                                    }
                                  }}
                                  className="text-danger"
                                >
                                  Désinscrire
                                </Button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>
                );
              })()}

              {/* Paiements — the séance purchases and the debt settlements.
                  A purchase is filtered by the module its enrollment belongs to;
                  a debt settlement covers the whole account, so it is only
                  listed when no module filter is on. */}
              {detailsTab === "payments" && (() => {
                const moduleOptions = getStudentModuleOptions(selectedStudent);
                const moduleOfEnrollment = (enrollmentId?: string) => {
                  const enr = enrollments.find((e) => e.id === enrollmentId);
                  const sub = enr ? subscriptions.find((s) => s.id === enr.subscriptionId) : undefined;
                  const sess = sub ? sessions.find((se) => se.id === sub.sessionId) : undefined;
                  return sess?.moduleId;
                };
                const payList = studentPayments(db, selectedStudent.id).filter((p) => {
                  if (txModuleFilter === "all") return true;
                  return moduleOfEnrollment(p.enrollmentId) === txModuleFilter;
                });
                const totalPaid = payList.reduce((s, p) => s + p.amountPaid, 0);
                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2 bg-canvas/40 border border-line rounded-xl p-2">
                      <label className="text-[10px] font-bold text-muted uppercase shrink-0">Module :</label>
                      <Select value={txModuleFilter} onChange={(e) => setTxModuleFilter(e.target.value)} className="w-52">
                        <option value="all">Tous les modules</option>
                        {moduleOptions.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </Select>
                      <span className="text-[10px] text-muted ms-auto font-mono">
                        {payList.length} paiement(s) · {formatDA(totalPaid)} versés
                      </span>
                    </div>

                    {/* ---- LES DETTES & FRAIS DIVERS DE CET ÉLÈVE -------------
                        Ils ne sont pas de la scolarité et ne se lisent donc pas
                        dans la liste des versements de séances : livres, tenues,
                        sorties, ou ce que l'école a avancé de sa caisse. Chacun
                        montre ce qu'il a coûté, ce qui a été versé dessus, ce
                        qu'il reste à payer et le détail de ses règlements. */}
                    {(() => {
                      const charges = studentChargesOf(db, selectedStudent.id);
                      const due = studentChargeDebt(db, selectedStudent.id);
                      return (
                        <div className="space-y-2 rounded-xl border border-line bg-canvas/30 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                              <Receipt className="h-3.5 w-3.5" /> Dettes &amp; frais divers (
                              {charges.length})
                              {due > 0 && (
                                <Badge tone="danger" className="ml-1 font-mono text-[10px]">
                                  {formatDA(due)} dus
                                </Badge>
                              )}
                            </span>
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setIsDetailsOpen(false);
                                  openChargeForm(selectedStudent);
                                }}
                                className="gap-1.5"
                              >
                                <Plus className="h-3.5 w-3.5" /> Nouveau frais
                              </Button>
                              {due > 0 && (
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    setIsDetailsOpen(false);
                                    openCharges(selectedStudent, "pay");
                                  }}
                                  className="gap-1.5"
                                >
                                  <Wallet className="h-3.5 w-3.5" /> Encaisser
                                </Button>
                              )}
                            </div>
                          </div>
                          {charges.length === 0 ? (
                            <p className="py-3 text-center text-[11px] italic text-muted">
                              Aucun frais n&apos;a été porté au compte de cet élève.
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {charges.map((c) => (
                                <ChargeCard key={c.id} charge={c} />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {payEdit && (
                      <div className="space-y-3 rounded-xl border border-primary/30 bg-primary-50/40 p-3">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-primary">
                          Corriger le paiement du {payEdit.date.substring(0, 10)}
                        </span>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label className="mb-1 block text-[10px] font-bold uppercase text-muted">
                              Montant versé (DA)
                            </label>
                            <Input
                              type="number"
                              min={0}
                              value={payAmount || ""}
                              onChange={(e) => setPayAmount(Math.max(0, Number(e.target.value) || 0))}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] font-bold uppercase text-muted">
                              Mois concerné
                            </label>
                            <Select
                              value={payMonth}
                              onChange={(e) => setPayMonth(e.target.value)}
                              className="w-full"
                            >
                              {Array.from({ length: 12 }, (_, i) => `M${i + 1}`).map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </Select>
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] font-bold uppercase text-muted">
                              Description
                            </label>
                            <Input value={payNote} onChange={(e) => setPayNote(e.target.value)} />
                          </div>
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="outline" onClick={() => setPayEdit(null)}>
                            Annuler
                          </Button>
                          <Button size="sm" onClick={savePayEdit} disabled={payBusy}>
                            Enregistrer
                          </Button>
                        </div>
                      </div>
                    )}
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {payList.length === 0 ? (
                        <p className="text-xs text-muted italic">Aucun paiement pour ce filtre.</p>
                      ) : (
                        payList.map((p) => {
                          const isDebt = p.type === "debt_payment";
                          const enr = enrollments.find((e) => e.id === p.enrollmentId);
                          return (
                            <div
                              key={p.id}
                              className={`text-xs p-3 rounded-xl border ${
                                p.rest > 0 ? "bg-danger/5 border-danger/40" : "bg-canvas border-line"
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <strong className="text-ink flex items-center gap-1.5">
                                    <Badge tone={isDebt ? "success" : "primary"} className="text-[9px] px-1.5 py-0">
                                      {isDebt ? "Règlement de dette" : "Achat de séances"}
                                    </Badge>
                                    {enr ? enrollmentLabel(db, enr) : p.description ?? "—"}
                                  </strong>
                                  <span className="text-[10px] text-muted">
                                    {p.date.substring(0, 16).replace("T", " ")}
                                    {p.description && enr ? ` · ${p.description}` : ""}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <strong className="font-bold text-success">
                                    +{formatDA(p.amountPaid)}
                                  </strong>
                                  {/* Le reçu se réimprime des mois plus tard :
                                      la famille l'a perdu, ou l'école en veut
                                      un double pour son classeur. C'est le
                                      papier de l'école, celui-là même qui sort
                                      au moment de l'encaissement. */}
                                  {can("print_receipt") && (
                                    <button
                                      onClick={() => printPaymentReceipt(p)}
                                      title="Imprimer le reçu de ce paiement"
                                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-line text-primary hover:bg-primary-50"
                                    >
                                      <Printer className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {/* Un règlement de dette a soldé des restes
                                      répartis sur plusieurs achats : il ne se
                                      supprime pas, il se re-encaisse. */}
                                  {can("edit_payment") && (
                                    <button
                                      disabled={isDebt}
                                      onClick={() => openPayEdit(p)}
                                      title={
                                        isDebt
                                          ? "Un règlement de dette ne se modifie pas"
                                          : "Modifier ce paiement"
                                      }
                                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-line text-primary hover:bg-primary-50 disabled:cursor-not-allowed disabled:opacity-30"
                                    >
                                      <Edit className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                  {can("delete_payment") && (
                                    <button
                                      disabled={payBusy || isDebt}
                                      onClick={() => removePayment(p)}
                                      title={
                                        isDebt
                                          ? "Un règlement de dette ne se supprime pas"
                                          : "Supprimer ce paiement"
                                      }
                                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-line text-danger hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-30"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {!isDebt && (
                                <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-line/60 pt-1.5 text-[10px] text-muted sm:grid-cols-3">
                                  <span>Séances: <strong className="text-ink">{p.seancesPurchased}</strong></span>
                                  <span>Prix séance: <strong className="text-ink">{formatDA(p.unitPrice)}</strong></span>
                                  <span>Brut: <strong className="text-ink">{formatDA(p.grossTotal)}</strong></span>
                                  <span>
                                    Remise:{" "}
                                    <strong className="text-warning">
                                      {p.discountValue && p.discountValue > 0
                                        ? discountLabel({ type: p.discountType ?? "percent", value: p.discountValue })
                                        : "—"}
                                    </strong>
                                  </span>
                                  <span>Net: <strong className="text-primary">{formatDA(p.netTotal)}</strong></span>
                                  <span>
                                    Reste:{" "}
                                    <strong className={p.rest > 0 ? "text-danger" : "text-ink"}>{formatDA(p.rest)}</strong>
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })()}

              {detailsTab === "attendance" && (() => {
                const moduleOptions = getStudentModuleOptions(selectedStudent);
                const inDateWindow = (when: Date) => {
                  if (attDateMode === "month" && attMonth) {
                    const key = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}`;
                    if (key !== attMonth) return false;
                  }
                  if (attDateMode === "range") {
                    if (attStart && when < new Date(`${attStart}T00:00:00`)) return false;
                    if (attEnd && when > new Date(`${attEnd}T23:59:59.999`)) return false;
                  }
                  return true;
                };
                const attList = attendance.filter((att) => {
                  if (att.studentId !== selectedStudent.id) return false;
                  if (attModuleFilter !== "all") {
                    const sess = sessions.find((se) => se.id === att.sessionId);
                    if (!sess || sess.moduleId !== attModuleFilter) return false;
                  }
                  // Les trois statuts se filtrent chacun pour eux-mêmes : une
                  // séance ANNULÉE n'est ni une présence ni une absence, et se
                  // rangeait pourtant avec les présences.
                  if (attKindFilter === "absent" && att.status !== "absent") return false;
                  if (attKindFilter === "cancelled" && att.status !== "cancelled") return false;
                  if (
                    attKindFilter === "present" &&
                    att.status !== "present" &&
                    att.status !== "late"
                  ) {
                    return false;
                  }
                  return inDateWindow(new Date(att.timestamp));
                });
                // Automatic weekly-absence charges, shown alongside real scans so
                // the presence history tells the whole story (a "-price DA" entry
                // for every module week the student never showed up for).
                const penList = absencePenalties.filter((pen) => {
                  if (pen.studentId !== selectedStudent.id) return false;
                  if (attModuleFilter !== "all" && pen.moduleId !== attModuleFilter) return false;
                  if (attKindFilter === "present" || attKindFilter === "cancelled") return false;
                  return inDateWindow(new Date(`${pen.periodEnd}T12:00:00`));
                });
                const presentCount = attList.filter(
                  (a) => a.status === "present" || a.status === "late",
                ).length;
                const lateCount = attList.filter((a) => a.status === "late").length;
                const absentTotal = attList.filter((a) => a.status === "absent").length + penList.length;
                const cancelledCount = attList.filter((a) => a.status === "cancelled").length;
                const chargedTotal =
                  attList.reduce((sum, a) => sum + a.amountDeducted, 0) +
                  penList.reduce((sum, p) => sum + p.amount, 0);
                const fmtDay = (d: string) => d.split("-").reverse().join("/");
                // Ses séances libres solo : elles vivent hors des emplois du
                // temps, donc hors des filtres « module » — elles s'affichent
                // dans leur propre bloc, toujours en entier.
                const soloRows = studentSoloSeances(db, selectedStudent.id);
                const rows = [
                  ...attList.map((att) => ({ kind: "att" as const, id: att.id, when: new Date(att.timestamp), att })),
                  ...penList.map((pen) => ({ kind: "pen" as const, id: pen.id, when: new Date(`${pen.periodEnd}T12:00:00`), pen })),
                ].sort((a, b) => b.when.getTime() - a.when.getTime());
                return (
                  <div className="space-y-3">
                    {/* LES DEUX LECTURES DE SES SÉANCES.
                        « Par emploi du temps » répond à « où en est-il, cours par
                        cours ? » : ses présences, ses absences et ses séances
                        annulées rangées sous chaque emploi du temps, mois par
                        mois. « Journal » répond à « que s'est-il passé tel
                        jour ? » : la même matière à plat, dans l'ordre du temps,
                        où chaque ligne se corrige et se supprime. */}
                    <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line bg-canvas/40 p-1.5">
                      {([
                        ["emploi", "Par emploi du temps"],
                        ["journal", "Journal chronologique"],
                      ] as const).map(([mode, label]) => (
                        <button
                          key={mode}
                          onClick={() => setAttView(mode)}
                          className={`rounded-lg px-3 py-1.5 text-[11px] font-bold transition-colors ${
                            attView === mode
                              ? "bg-primary text-white"
                              : "text-muted hover:bg-primary-50 hover:text-ink"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                      <span className="ms-auto pe-1 text-[10px] text-muted">
                        {attView === "emploi"
                          ? "Toutes ses séances, groupées sous leur emploi du temps"
                          : "Toutes ses séances à plat — corrigeables ligne par ligne"}
                      </span>
                    </div>

                    {attView === "emploi" && <AttendanceBreakdown student={selectedStudent} />}

                    {/* LES SÉANCES LIBRES SOLO DE CET ÉLÈVE.
                        Elles ne sont ni un pointage, ni une inscription : elles
                        n'appartiennent à aucun emploi du temps et à aucun mois.
                        Elles ont pourtant bien eu lieu, et il les a payées — sa
                        fiche doit donc les montrer, avec leur date et leur prix. */}
                    {soloRows.length > 0 && (
                      <div className="rounded-xl border border-primary/30 bg-primary-50/30 p-3">
                        <strong className="mb-2 block text-[10px] font-bold uppercase tracking-wider text-primary">
                          🎟️ Séances libres solo ({soloRows.length})
                        </strong>
                        <div className="max-h-40 space-y-1.5 overflow-y-auto">
                          {soloRows.map((g) => {
                            const t = soloSeanceTotals(g);
                            const teach = teachers.find((x) => x.id === g.teacherId);
                            return (
                              <div
                                key={g.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs"
                              >
                                <span className="min-w-0">
                                  <strong className="block truncate text-ink">{g.title}</strong>
                                  <span className="block text-[10px] text-muted">
                                    {fmtDay(g.date)} · {g.startTime}-{g.endTime}
                                    {teach ? ` · ${teach.firstName} ${teach.lastName}` : ""}
                                    {g.salleId ? ` · Salle ${salles.find((sl) => sl.id === g.salleId)?.name ?? "—"}` : ""}
                                  </span>
                                  {g.description && (
                                    <span className="block text-[10px] italic text-muted">{g.description}</span>
                                  )}
                                </span>
                                <Badge tone="success" className="font-mono text-[10px]">
                                  {formatDA(t.pricePerStudent)}
                                </Badge>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}


                    {attView === "journal" && (<>
                    <div className="flex flex-wrap items-center gap-2 bg-canvas/40 border border-line rounded-xl p-2">
                      <label className="text-[10px] font-bold text-muted uppercase shrink-0">Module :</label>
                      <Select value={attModuleFilter} onChange={(e) => setAttModuleFilter(e.target.value)} className="w-44">
                        <option value="all">Tous les modules</option>
                        {moduleOptions.map((m) => (
                          <option key={m.id} value={m.id}>{m.name}</option>
                        ))}
                      </Select>

                      <label className="text-[10px] font-bold text-muted uppercase shrink-0 ms-2">Date :</label>
                      <div className="flex gap-1">
                        {([
                          ["all", "Tout"],
                          ["month", "Par mois"],
                          ["range", "Période"],
                        ] as const).map(([mode, label]) => (
                          <Button
                            key={mode}
                            size="sm"
                            variant={attDateMode === mode ? "primary" : "outline"}
                            onClick={() => setAttDateMode(mode)}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>

                      {attDateMode === "month" && (
                        <Input
                          type="month"
                          value={attMonth}
                          onChange={(e) => setAttMonth(e.target.value)}
                          className="w-40"
                        />
                      )}
                      {attDateMode === "range" && (
                        <div className="flex items-center gap-1.5">
                          <Input type="date" value={attStart} onChange={(e) => setAttStart(e.target.value)} className="w-36" />
                          <span className="text-[10px] text-muted">→</span>
                          <Input type="date" value={attEnd} onChange={(e) => setAttEnd(e.target.value)} className="w-36" />
                        </div>
                      )}

                      <label className="text-[10px] font-bold text-muted uppercase shrink-0 ms-2">Type :</label>
                      <div className="flex gap-1">
                        {([
                          ["all", "Tout"],
                          ["present", "Présences"],
                          ["absent", "Absences"],
                          ["cancelled", "Annulées"],
                        ] as const).map(([mode, label]) => (
                          <Button
                            key={mode}
                            size="sm"
                            variant={attKindFilter === mode ? "primary" : "outline"}
                            onClick={() => setAttKindFilter(mode)}
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                    </div>

                    {/* Compte-rendu du filtre courant */}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                      <div className="rounded-xl border border-success/30 bg-success/5 p-2 text-center">
                        <span className="block text-[10px] font-semibold text-muted">Présences</span>
                        <strong className="text-sm text-success">{presentCount}</strong>
                      </div>
                      <div className="rounded-xl border border-warning/30 bg-warning/5 p-2 text-center">
                        <span className="block text-[10px] font-semibold text-muted">Dont retards</span>
                        <strong className="text-sm text-warning">{lateCount}</strong>
                      </div>
                      <div className="rounded-xl border border-danger/30 bg-danger/5 p-2 text-center">
                        <span className="block text-[10px] font-semibold text-muted">Absences</span>
                        <strong className="text-sm text-danger">{absentTotal}</strong>
                      </div>
                      {/* La séance annulée a son propre compteur : elle n'a pas eu
                          lieu, elle ne coûte rien, et elle se comptait jusqu'ici
                          avec les présences. */}
                      <div className="rounded-xl border border-primary/30 bg-primary/5 p-2 text-center">
                        <span className="block text-[10px] font-semibold text-muted">
                          Séances annulées
                        </span>
                        <strong className="text-sm text-primary">{cancelledCount}</strong>
                      </div>
                      <div className="rounded-xl border border-line bg-canvas/40 p-2 text-center">
                        <span className="block text-[10px] font-semibold text-muted">Total débité</span>
                        <strong className="text-sm text-ink">{formatDA(chargedTotal)}</strong>
                      </div>
                    </div>

                    <div className="space-y-2 max-h-72 overflow-y-auto">
                      {rows.length === 0 ? (
                        <p className="text-xs text-muted italic">
                          Aucune présence, absence ni séance annulée pour ces filtres.
                        </p>
                      ) : (
                        rows.map((row) => {
                          if (row.kind === "att") {
                            const att = row.att;
                            const s = sessions.find((se) => se.id === att.sessionId);
                            const modName = s ? modules.find((m) => m.id === s.moduleId)?.name : "Module";
                            const grpName = s ? groups.find((g) => g.id === s.groupId)?.name : undefined;
                            const salleName = s ? salles.find((sl) => sl.id === s.salleId)?.name : undefined;
                            // TROIS STATUTS, TROIS LIGNES DIFFÉRENTES. Une séance
                            // ANNULÉE n'a pas eu lieu : elle s'affichait pourtant
                            // « Présence … Absent », le seul statut que la ligne
                            // ne savait pas dire. Chacun porte maintenant son nom,
                            // sa couleur et son prix.
                            const isAbsent = att.status === "absent";
                            const isCancelled = att.status === "cancelled";
                            const kindLabel = isCancelled
                              ? "Séance annulée"
                              : isAbsent
                                ? "Absence"
                                : "Présence";
                            return (
                              <div
                                key={att.id}
                                className={`flex flex-wrap justify-between items-center gap-2 text-xs p-3 rounded-xl border ${
                                  isCancelled
                                    ? "bg-primary/5 border-primary/30"
                                    : isAbsent
                                      ? "bg-danger/5 border-danger/30"
                                      : "bg-canvas border-line"
                                }`}
                              >
                                <div className="min-w-0">
                                  <strong className="text-ink block">
                                    {kindLabel}: {modName}
                                    {grpName ? <span className="text-muted font-semibold"> — {grpName}</span> : null}
                                    {att.substituteGroup && (
                                      <Badge tone="primary" className="ms-1.5 text-[9px] px-1.5 py-0">
                                        <Repeat className="me-0.5 inline h-2.5 w-2.5" /> Autre groupe
                                      </Badge>
                                    )}
                                  </strong>
                                  <span className="text-[10px] text-muted">
                                    {att.timestamp.substring(0, 16).replace("T", " ")}
                                    {s ? ` · ${s.startTime}-${s.endTime}` : ""}
                                    {salleName ? ` · Salle ${salleName}` : ""}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <Badge
                                    tone={
                                      att.status === "present"
                                        ? "success"
                                        : att.status === "late"
                                          ? "warning"
                                          : att.status === "cancelled"
                                            ? "primary"
                                            : "danger"
                                    }
                                  >
                                    {att.status === "present"
                                      ? "Présent"
                                      : att.status === "late"
                                        ? "En retard"
                                        : att.status === "cancelled"
                                          ? "Annulée"
                                          : "Absent"}
                                  </Badge>
                                  {isCancelled ? (
                                    <span
                                      className="text-[10px] font-bold text-primary"
                                      title="La séance n'a pas eu lieu : rien n'est consommé, rien n'est débité"
                                    >
                                      Rien débité
                                    </span>
                                  ) : att.preStart || att.freePeriodId ? (
                                    <span
                                      className="text-[10px] font-bold text-success"
                                      title={
                                        att.preStart
                                          ? "Séance offerte : abonnement pas encore commencé"
                                          : "Séance offerte : période gratuite"
                                      }
                                    >
                                      Offert ({att.waivedAmount ?? 0} DA)
                                    </span>
                                  ) : (
                                    <span
                                      className="font-bold text-danger text-[10px]"
                                      title={
                                        isAbsent
                                          ? "Absence : la place était tenue, la séance est due"
                                          : "Séance suivie et facturée"
                                      }
                                    >
                                      -{formatDA(att.amountDeducted)}
                                    </span>
                                  )}
                                  <button
                                    onClick={() => openEditAtt(att)}
                                    title="Modifier cette présence"
                                    className="p-1.5 rounded-lg text-muted hover:bg-primary-50 hover:text-primary transition-colors"
                                  >
                                    <Edit className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    onClick={() => setDeletingAtt(att)}
                                    title="Supprimer ce pointage (et rendre ce qu'il a débité)"
                                    className="p-1.5 rounded-lg text-muted hover:bg-danger/10 hover:text-danger transition-colors"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          }
                          const pen = row.pen;
                          const s = sessions.find((se) => se.id === pen.sessionId);
                          const modName = modules.find((m) => m.id === pen.moduleId)?.name ?? "Module";
                          const grpName = s ? groups.find((g) => g.id === s.groupId)?.name : undefined;
                          return (
                            <div key={pen.id} className="flex flex-wrap justify-between items-center gap-2 text-xs bg-danger/5 border border-danger/30 p-3 rounded-xl">
                              <div className="min-w-0">
                                <strong className="text-ink block">
                                  Absence facturée: {modName}
                                  {grpName ? <span className="text-muted font-semibold"> — {grpName}</span> : null}
                                </strong>
                                <span className="text-[10px] text-muted">
                                  Semaine du {fmtDay(pen.periodStart)} au {fmtDay(pen.periodEnd)}
                                  {" · "}séances restantes après :{" "}
                                  <span className={pen.remainingAfter === 0 ? "text-danger font-bold" : ""}>
                                    {pen.remainingAfter}
                                  </span>
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <Badge tone="danger">Absent (semaine)</Badge>
                                <span className="font-bold text-danger text-[10px]">-1 séance</span>
                                <button
                                  onClick={() => setDeletingPen(pen)}
                                  title="Supprimer cette absence (et recréditer la séance)"
                                  className="p-1.5 rounded-lg text-muted hover:bg-danger/10 hover:text-danger transition-colors"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                    </>)}
                  </div>
                );
              })()}
            </div>

            <div className="flex justify-end pt-2 border-t border-line">
              <Button onClick={() => setIsDetailsOpen(false)}>Fermer</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Correct one presence — the amount only drives the teacher's share */}
      <Modal open={!!editingAtt} onClose={closeAttModals} title="Modifier la présence">
        {editingAtt && (() => {
          const s = sessions.find((se) => se.id === editingAtt.sessionId);
          const modName = s ? modules.find((m) => m.id === s.moduleId)?.name ?? "Module" : "Module";
          const grpName = s ? groups.find((g) => g.id === s.groupId)?.name ?? "-" : "-";
          const owner = students.find((st) => st.id === editingAtt.studentId);
          return (
            <div className="space-y-4">
              <div className="rounded-xl border border-line bg-canvas p-3 text-xs space-y-0.5">
                <strong className="block text-ink">
                  {modName} — {grpName}
                  {editingAtt.substituteGroup && (
                    <Badge tone="primary" className="ms-1.5 text-[9px] px-1.5 py-0">Autre groupe</Badge>
                  )}
                </strong>
                <span className="block text-muted">
                  {owner ? `${owner.firstName} ${owner.lastName} · ` : ""}
                  {s ? `${formatDays(s.days)} · ${s.startTime}-${s.endTime}` : ""}
                </span>
                <span className="block text-muted">
                  Prix de la séance d&apos;origine : {formatDA(editingAtt.amountDeducted)}
                </span>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted">Statut</label>
                <Select
                  value={attEditStatus}
                  onChange={(e) => setAttEditStatus(e.target.value as AttendanceStatus)}
                  className="w-full"
                >
                  <option value="present">Présent</option>
                  <option value="late">En retard</option>
                  <option value="absent">Absent</option>
                </Select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted">Date et heure</label>
                <Input type="datetime-local" value={attEditDate} onChange={(e) => setAttEditDate(e.target.value)} />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-muted">
                  Prix de la séance retenu (DA)
                </label>
                <Input
                  type="number"
                  min={0}
                  value={attEditAmount}
                  onChange={(e) => setAttEditAmount(Number(e.target.value))}
                />
                <p className="mt-1 text-[10px] text-muted">
                  Aucun montant n&apos;est débité à l&apos;élève : ce prix sert uniquement à calculer
                  la part due à l&apos;enseignant. Mettez <strong>0</strong> pour une séance offerte.
                </p>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={closeAttModals} disabled={attBusy}>Annuler</Button>
                <Button onClick={handleUpdateAtt} disabled={attBusy || !attEditDate}>
                  {attBusy ? "Enregistrement…" : "Enregistrer"}
                </Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Delete one presence — refunds the séance and clears the teacher due */}
      <Modal open={!!deletingAtt} onClose={closeAttModals} title="Supprimer la présence">
        {deletingAtt && (() => {
          const s = sessions.find((se) => se.id === deletingAtt.sessionId);
          const modName = s ? modules.find((m) => m.id === s.moduleId)?.name ?? "Module" : "Module";
          const grpName = s ? groups.find((g) => g.id === s.groupId)?.name ?? "-" : "-";
          const owner = students.find((st) => st.id === deletingAtt.studentId);
          return (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <p className="text-xs leading-relaxed text-ink">
                  La présence sera supprimée, la séance consommée sera recréditée sur son
                  inscription et la part due à l&apos;enseignant pour cette séance sera annulée.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-canvas p-3 text-xs space-y-0.5">
                <strong className="block text-ink">{modName} — {grpName}</strong>
                <span className="block text-muted">
                  {owner ? `${owner.firstName} ${owner.lastName} · ` : ""}
                  {deletingAtt.timestamp.substring(0, 16).replace("T", " ")}
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={closeAttModals} disabled={attBusy}>Annuler</Button>
                <Button variant="danger" onClick={handleDeleteAtt} disabled={attBusy}>
                  {attBusy ? "Suppression…" : "Supprimer"}
                </Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Delete one automatic weekly-absence charge */}
      <Modal open={!!deletingPen} onClose={closeAttModals} title="Supprimer l'absence facturée">
        {deletingPen && (() => {
          const modName = modules.find((m) => m.id === deletingPen.moduleId)?.name ?? "Module";
          const owner = students.find((st) => st.id === deletingPen.studentId);
          const fmt = (d: string) => d.split("-").reverse().join("/");
          return (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 rounded-xl border border-danger/30 bg-danger/5 p-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
                <p className="text-xs leading-relaxed text-ink">
                  L&apos;absence hebdomadaire sera supprimée et la séance décomptée sera recréditée
                  sur l&apos;inscription de l&apos;élève.
                </p>
              </div>

              <div className="rounded-xl border border-line bg-canvas p-3 text-xs space-y-0.5">
                <strong className="block text-ink">{modName}</strong>
                <span className="block text-muted">
                  {owner ? `${owner.firstName} ${owner.lastName} · ` : ""}
                  Semaine du {fmt(deletingPen.periodStart)} au {fmt(deletingPen.periodEnd)}
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={closeAttModals} disabled={attBusy}>Annuler</Button>
                <Button variant="danger" onClick={handleDeletePenalty} disabled={attBusy}>
                  {attBusy ? "Suppression…" : "Supprimer"}
                </Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Card scanner Modal */}
      <Modal open={isScanOpen} onClose={() => { setIsScanOpen(false); setScanResult(null); }} title="Scanner de carte RFID">
        <div className="space-y-4">
          <p className="text-xs text-muted">
            Scannez une carte RFID à l&apos;aide d&apos;un lecteur physique ou saisissez manuellement le code de la carte pour simuler.
          </p>

          <div className="flex gap-2">
            <Input
              value={scanRfidInput}
              onChange={(e) => setScanRfidInput(e.target.value)}
              placeholder="RFID-XXXX"
              className="flex-1 font-mono uppercase"
              onKeyDown={(e) => e.key === "Enter" && handleScanCard()}
              autoFocus
            />
            <Button onClick={handleScanCard}>Valider</Button>
          </div>

          {scanResult && (
            <div className={`p-4 rounded-xl border ${scanResult.ok ? "bg-success/10 border-success/30 text-success" : "bg-danger/10 border-danger/30 text-danger"} space-y-2 text-xs`}>
              <h4 className="font-bold flex items-center gap-1.5">
                {scanResult.ok ? "✔ Succès" : "❌ Échec"}
              </h4>
              <p><strong>Élève:</strong> {scanResult.studentName}</p>
              <p>{scanResult.msg}</p>
              {scanResult.ok && (
                <>
                  <p><strong>Consommé:</strong> {scanResult.consumed ? "1 séance" : "aucune séance"}</p>
                  {scanResult.remaining !== undefined && (
                    <p><strong>Séances restantes:</strong> {scanResult.remaining}</p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Alert Low Balance Modal */}
      <Modal
        open={isAlertLowBalanceOpen}
        onClose={() => setIsAlertLowBalanceOpen(false)}
        title="Alerte soldes presque épuisés"
      >
        <div className="space-y-4">
          <p className="text-xs text-muted">
            Les étudiants suivants ont au moins une inscription presque épuisée (2 séances ou moins).
            Chaque élève sélectionné reçoit une notification dans l&apos;application et un message
            WhatsApp personnalisé — envoyé au parent rattaché, ou à l&apos;élève à défaut.
          </p>

          {/* Automatic alert settings (Email & WhatsApp toggles) */}
          <div className="bg-canvas border border-line p-3.5 rounded-2xl space-y-2.5">
            <h4 className="text-[11px] uppercase font-bold text-muted tracking-wider">Alertes Automatiques (au passage de carte)</h4>
            <div className="flex flex-col sm:flex-row gap-4">
              <label className="flex items-center gap-2 text-xs text-ink cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={autoSendWhatsapp}
                  onChange={(e) => setAutoSendWhatsapp(e.target.checked)}
                  className="rounded text-primary focus:ring-primary border-line h-4 w-4 bg-surface"
                />
                Envoi automatique WhatsApp
              </label>
              <label className="flex items-center gap-2 text-xs text-ink cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={autoSendEmail}
                  onChange={(e) => setAutoSendEmail(e.target.checked)}
                  className="rounded text-primary focus:ring-primary border-line h-4 w-4 bg-surface"
                />
                Envoi automatique Email
              </label>
            </div>
          </div>

          {/* List of low balance students */}
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {students.filter(isSoonToRunOut).length === 0 ? (
              <p className="text-xs text-muted italic p-4 text-center">Aucun étudiant n&apos;a de séances presque épuisées en ce moment.</p>
            ) : (
              <>
                <div className="flex justify-between items-center px-1 pb-1">
                  <label className="flex items-center gap-2 text-xs font-bold text-ink cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedAlertStudentIds.length === students.filter(isSoonToRunOut).length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedAlertStudentIds(students.filter(isSoonToRunOut).map(s => s.id));
                        } else {
                          setSelectedAlertStudentIds([]);
                        }
                      }}
                      className="rounded text-primary focus:ring-primary border-line h-4 w-4 bg-surface"
                    />
                    Tout Sélectionner
                  </label>
                  <span className="text-[10px] text-muted font-mono">
                    {selectedAlertStudentIds.length} / {students.filter(isSoonToRunOut).length} élèves
                  </span>
                </div>

                {students.filter(isSoonToRunOut).map((stu) => {
                  const isChecked = selectedAlertStudentIds.includes(stu.id);
                  const parentObj = parents.find((p) => p.id === stu.parentId);

                  return (
                    <div
                      key={stu.id}
                      className="flex items-center justify-between p-2.5 bg-canvas/30 border border-line rounded-xl gap-3 hover:bg-primary-50/10 transition-colors"
                    >
                      <label className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            if (isChecked) {
                              setSelectedAlertStudentIds(selectedAlertStudentIds.filter(id => id !== stu.id));
                            } else {
                              setSelectedAlertStudentIds([...selectedAlertStudentIds, stu.id]);
                            }
                          }}
                          className="rounded text-primary focus:ring-primary border-line h-4 w-4 bg-surface"
                        />
                        <div className="min-w-0">
                          <strong className="text-xs text-ink block truncate">{stu.firstName} {stu.lastName}</strong>
                          <span className="text-[10px] text-muted block truncate">
                            Parent: {parentObj ? `${parentObj.firstName} (${parentObj.phone})` : "Aucun"}
                          </span>
                        </div>
                      </label>
                      <Badge tone="danger" className="font-mono text-[10px]">
                        {remainingFor(stu)} séance(s)
                      </Badge>
                    </div>
                  );
                })}
              </>
            )}
          </div>

          {/* Action button */}
          <div className="flex justify-end gap-2 pt-4 border-t border-line">
            <Button variant="outline" onClick={() => setIsAlertLowBalanceOpen(false)}>
              Fermer
            </Button>
            <Button
              disabled={selectedAlertStudentIds.length === 0 || sendingAlerts}
              onClick={handleSendLowBalanceAlerts}
              className="flex items-center gap-2"
            >
              <Send className="h-4 w-4" />
              {sendingAlerts
                ? "Envoi en cours…"
                : `Envoyer les alertes (${selectedAlertStudentIds.length})`}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Print payments over a period — pick range, generate, print */}
      <Modal
        open={isPrintPayOpen}
        onClose={() => setIsPrintPayOpen(false)}
        title="Imprimer les paiements — sélectionner la période"
      >
        <div className="space-y-4">
          {selectedStudent && (
            <div className="bg-canvas border border-line rounded-xl p-3 text-xs">
              <span className="text-[10px] text-muted block uppercase">Élève</span>
              <strong className="text-ink block mt-0.5">
                {selectedStudent.firstName} {selectedStudent.lastName}
              </strong>
              <span className="text-muted">
                Séances restantes: {remainingFor(selectedStudent)}
                {debtFor(selectedStudent) > 0 && (
                  <strong className="text-danger"> · Dette: {formatDA(debtFor(selectedStudent))}</strong>
                )}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-muted mb-1">Date de début</label>
              <Input type="date" value={printPayStart} onChange={(e) => setPrintPayStart(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-muted mb-1">Date de fin</label>
              <Input type="date" value={printPayEnd} onChange={(e) => setPrintPayEnd(e.target.value)} />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={() => setIsPrintPayOpen(false)}>
              Annuler
            </Button>
            <Button onClick={handlePrintPayments} className="flex items-center gap-2">
              <Printer className="h-4 w-4" /> Générer & Imprimer
            </Button>
          </div>
        </div>
      </Modal>

      {/* Custom Print Invoice Confirmation Modal */}
      <Modal 
        open={printConfirmData !== null} 
        onClose={() => setPrintConfirmData(null)} 
        title="Reçu de Paiement"
      >
        <div className="space-y-6 text-center py-4">
          <div className="mx-auto w-12 h-12 bg-primary-50 rounded-full flex items-center justify-center text-primary text-xl">
            🖨️
          </div>
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-ink">Paiement enregistré avec succès !</h3>
            <p className="text-xs text-muted max-w-sm mx-auto leading-relaxed">
              {printConfirmData?.plan === "month" ? (
                <>
                  <strong>Abonnement mensuel de {printConfirmData?.seances} séance(s)</strong>, valable
                  jusqu&apos;au <strong>{formatDateFr(printConfirmData?.expiryDate)}</strong>, enregistré pour{" "}
                </>
              ) : (
                <>
                  <strong>{printConfirmData?.seances} séance(s)</strong> ajoutée(s) à l&apos;inscription de{" "}
                </>
              )}
              <strong>{printConfirmData?.student.firstName} {printConfirmData?.student.lastName}</strong>{" "}
              ({printConfirmData?.moduleLabel}) — {printConfirmData?.amount} DA reçus
              {(printConfirmData?.rest ?? 0) > 0 && (
                <>, <strong className="text-danger">reste à payer {printConfirmData?.rest} DA</strong></>
              )}.
              Souhaitez-vous imprimer le reçu de paiement ?
            </p>
          </div>
          
          <div className="flex justify-center gap-3 pt-4 border-t border-line">
            <Button 
              variant="outline" 
              onClick={() => setPrintConfirmData(null)}
              className="px-5 py-2 rounded-xl text-xs font-bold"
            >
              Ignorer
            </Button>
            <Button 
              onClick={() => {
                if (printConfirmData) handlePrintInvoice(printConfirmData);
                setPrintConfirmData(null);
              }}
              className="px-5 py-2 rounded-xl text-xs font-bold"
            >
              Imprimer le Reçu
            </Button>
          </div>
        </div>
      </Modal>

      {/* Envoi WhatsApp (élève et/ou parent rattaché) */}
      {waTarget && (
        <WhatsAppMessageModal
          onClose={() => setWaTarget(null)}
          recipients={waTarget.recipients}
          students={waTarget.students}
          defaultRecipientIds={waTarget.defaultRecipientIds}
        />
      )}

      {/* Création d'un élève — the shared screen, also used by the dashboard
          and by every présence sheet. */}
      <CreateStudentModal open={isCreateOpen} onClose={() => setIsCreateOpen(false)} />

      {/* Modification — LE MÊME écran, rempli avec la fiche */}
      {editStudent && (
        <CreateStudentModal
          open
          student={students.find((s) => s.id === editStudent.id) ?? editStudent}
          onClose={() => setEditStudent(null)}
        />
      )}

      {/* Situation d'un élève : ses emplois du temps, ses présences du mois et
          ce qu'il lui reste à payer */}
      {situationOpen && (
        <StudentSituationModal
          onClose={() => setSituationOpen(false)}
          canCollect={can("pay")}
        />
      )}

      {/* Payer & recharger les soldes — replaces "Inscriptions" + "Renouvellement" */}
      {soldStudent && (
        <SoldManagerModal
          student={students.find((s) => s.id === soldStudent.id) ?? soldStudent}
          open
          onClose={() => setSoldStudent(null)}
        />
      )}

      {/* Dettes & frais divers — créer, encaisser, relire */}
      {chargeStudent && (
        <StudentChargesModal
          student={students.find((s) => s.id === chargeStudent.student.id) ?? chargeStudent.student}
          initialTab={chargeStudent.tab}
          onClose={() => setChargeStudent(null)}
        />
      )}

      {chargeFormStudent && (
        <ChargeFormModal
          student={students.find((s) => s.id === chargeFormStudent.id) ?? chargeFormStudent}
          onClose={() => setChargeFormStudent(null)}
        />
      )}

      {/* Frais d'inscription : l'encaissement ouvert par l'alerte de la carte */}
      {feeStudent && (
        <RegistrationFeeModal
          student={students.find((s) => s.id === feeStudent.id) ?? feeStudent}
          onClose={() => setFeeStudent(null)}
        />
      )}
    </div>
  );
}

// ---- Les boutons des cartes élèves -----------------------------------------

/** Un groupe d'actions du menu « ⋯ » d'une carte, sous son intitulé. */
function ActionGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1 block text-[9px] font-bold uppercase tracking-wider text-muted">{label}</span>
      <div className="grid grid-cols-2 gap-1.5">{children}</div>
    </div>
  );
}

/** Une action du menu « ⋯ » : icône + libellé, même gabarit partout. */
function ActionTile({
  icon: Icon,
  label,
  tone,
  disabled,
  title,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  tone?: "danger" | "whatsapp";
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  const cls =
    tone === "danger"
      ? "border-danger/40 bg-danger/10 text-danger hover:bg-danger hover:text-white"
      : tone === "whatsapp"
        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500 hover:text-white"
        : "border-line bg-canvas text-ink hover:border-primary/40 hover:bg-primary-50 hover:text-primary";
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${cls}`}
    >
      <Icon className="h-3.5 w-3.5" /> {label}
    </button>
  );
}

/** Un bouton-icône de la barre d'actions en pied de carte. */
function CardIconButton({
  icon: Icon,
  title,
  disabled,
  className = "",
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  disabled?: boolean;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-primary-50 hover:text-primary disabled:cursor-not-allowed disabled:opacity-35 ${className}`}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}
