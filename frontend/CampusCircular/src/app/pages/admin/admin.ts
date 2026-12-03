import { isPlatformBrowser } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  inject,
  PLATFORM_ID,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../data/auth.service';
import { MarketplaceMaterial, MaterialCategory } from '../../data/material-catalog';
import {
  AdminUser,
  ModerationService,
  PublicationReport,
  ReportStatus,
} from '../../data/moderation.service';
import { BackendPublicationStatus, PublicationService } from '../../data/publication.service';
import { ImageLightbox } from '../../shared/image-lightbox/image-lightbox';
import { MaterialArtwork } from '../../shared/material-artwork/material-artwork';

type AdminSection = 'dashboard' | 'publications' | 'reports' | 'users' | 'history';
type ReportFilter = 'Todas' | 'Pendientes' | 'Resueltas';
type ReportSeverityFilter = 'todas' | 'alta' | 'media' | 'baja';
type ReportSeverityLevel = 'alta' | 'media' | 'baja';
type PublicationFilter = 'Todas' | 'Activas' | 'Suspendidas' | 'Retiradas';
type PublicationDateFilter = 'todas' | 'hoy' | 'semana' | 'mes';
type UserRoleFilter = 'todos' | 'estudiante' | 'admin' | 'suspendido';
type UserChartRange = 'semester' | 'month';
type AuditTypeFilter = 'todos' | 'publicaciones' | 'reportes' | 'usuarios';

type ConfirmationAction = {
  type: 'suspendPublication' | 'retirePublication' | 'toggleUser';
  id: number;
  label: string;
  currentStatus?: string;
} | null;

export interface GrowthChartPoint {
  label: string;
  value: number;
  newCount: number;
  x: number;
  y: number;
}

export interface GrowthChartData {
  points: GrowthChartPoint[];
  linePath: string;
  areaPath: string;
  yTicks: { value: number; y: number }[];
  maxY: number;
}

export interface CategorySlice {
  category: MaterialCategory;
  count: number;
  percentage: number;
  color: string;
  dashArray: string;
  dashOffset: number;
}

export interface HeatmapCell {
  id: string;
  day: string;
  hour: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface HeatmapRow {
  day: string;
  cells: HeatmapCell[];
}

export interface AuditTimelineEvent {
  id: string;
  category: 'publicaciones' | 'reportes' | 'usuarios';
  action: string;
  actor: string;
  targetLabel: string;
  description: string;
  timestamp: number;
  tone: 'warning' | 'success' | 'info' | 'error';
  icon: string;
}

export interface AuditTimelineGroup {
  key: string;
  label: string;
  events: AuditTimelineEvent[];
}

const MONTH_SHORT_ES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Set', 'Oct', 'Nov', 'Dic'];
const HEATMAP_DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const HEATMAP_HOURS = ['08h', '10h', '12h', '14h', '16h', '18h', '20h'];
const DONUT_RADIUS = 60;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

@Component({
  selector: 'app-admin-page',
  standalone: true,
  imports: [RouterLink, MaterialArtwork, ImageLightbox],
  templateUrl: './admin.html',
})
export class AdminPage {
  readonly moderation = inject(ModerationService);
  readonly auth = inject(AuthService);
  private readonly publicationService = inject(PublicationService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly platformId = inject(PLATFORM_ID);

  readonly menuItems: { id: AdminSection; label: string; icon: string }[] = [
    { id: 'dashboard', label: 'Panel general', icon: 'dashboard' },
    { id: 'publications', label: 'Publicaciones', icon: 'inventory_2' },
    { id: 'reports', label: 'Reportes', icon: 'flag' },
    { id: 'users', label: 'Usuarios', icon: 'group' },
    { id: 'history', label: 'Historial', icon: 'history' },
  ];

  readonly heatmapHours = HEATMAP_HOURS;
  readonly donutRadius = DONUT_RADIUS;

  readonly section = signal<AdminSection>('dashboard');
  readonly reportFilter = signal<ReportFilter>('Todas');
  readonly reportSeverityFilter = signal<ReportSeverityFilter>('todas');
  readonly publicationFilter = signal<PublicationFilter>('Todas');
  readonly publicationCareerFilter = signal<string>('todas');
  readonly publicationDateFilter = signal<PublicationDateFilter>('todas');
  readonly userRoleFilter = signal<UserRoleFilter>('todos');
  readonly auditTypeFilter = signal<AuditTypeFilter>('todos');

  readonly reportSearch = signal('');
  readonly publicationSearch = signal('');
  readonly userSearch = signal('');
  readonly auditSearch = signal('');

  readonly showPubSuggestions = signal(false);
  readonly showUserSuggestions = signal(false);

  readonly userChartRange = signal<UserChartRange>('semester');
  readonly hoveredGrowthIndex = signal<number | null>(null);
  readonly hoveredCategory = signal<MaterialCategory | null>(null);
  readonly hoveredHeatmapCell = signal<HeatmapCell | null>(null);

  readonly triageReportId = signal<string | null>(null);
  readonly triageAuditNote = signal('');
  readonly selectedReport = signal<PublicationReport | null>(null);
  readonly selectedMaterial = signal<MarketplaceMaterial | null>(null);
  readonly selectedUser = signal<AdminUser | null>(null);
  readonly confirmation = signal<ConfirmationAction>(null);
  readonly notice = signal('');
  readonly busy = signal(false);
  readonly isMobileMenuOpen = signal(false);
  readonly lastSyncTimestamp = signal<number>(Date.now());

  readonly lightboxImages = signal<string[]>([]);
  readonly lightboxTitle = signal('');

  // Publication counts
  readonly allPublicationsCount = computed(() => this.moderation.adminPublications().length);
  readonly activePublicationsCount = computed(
    () =>
      this.moderation
        .adminPublications()
        .filter((p) => p.backendStatus === 'DISPONIBLE' || p.backendStatus === 'EN_NEGOCIACION')
        .length,
  );
  readonly suspendedPublicationsCount = computed(
    () => this.moderation.adminPublications().filter((p) => p.backendStatus === 'SUSPENDIDO').length,
  );
  readonly retiredPublicationsCount = computed(
    () =>
      this.moderation
        .adminPublications()
        .filter((p) => p.backendStatus === 'RETIRADA' || p.backendStatus === 'TRANSFERIDO').length,
  );

  readonly availableCareers = computed(() => {
    const unique = new Set<string>();
    for (const pub of this.moderation.adminPublications()) {
      const career = pub.career?.trim();
      if (career) unique.add(career);
    }
    return Array.from(unique).sort((a, b) => a.localeCompare(b, 'es'));
  });

  readonly publicationSuggestions = computed(() => {
    const q = this.publicationSearch().trim().toLocaleLowerCase('es');
    if (!q) return [];
    return this.moderation
      .adminPublications()
      .filter(
        (p) =>
          p.title.toLocaleLowerCase('es').includes(q) ||
          p.owner.toLocaleLowerCase('es').includes(q) ||
          p.category.toLocaleLowerCase('es').includes(q),
      )
      .slice(0, 5);
  });

  // User counts & suggestions
  readonly studentsCount = computed(
    () => this.moderation.users().filter((u) => u.rol !== 'ADMIN' && u.rol !== 'ADMIN_AUDITOR').length,
  );
  readonly adminsCount = computed(
    () => this.moderation.users().filter((u) => u.rol === 'ADMIN' || u.rol === 'ADMIN_AUDITOR').length,
  );
  readonly suspendedUsersCount = computed(
    () => this.moderation.users().filter((u) => u.estado === 'SUSPENDIDO').length,
  );

  readonly userSuggestions = computed(() => {
    const q = this.userSearch().trim().toLocaleLowerCase('es');
    if (!q) return [];
    return this.moderation
      .users()
      .filter(
        (u) =>
          u.fullName.toLocaleLowerCase('es').includes(q) ||
          u.email.toLocaleLowerCase('es').includes(q) ||
          String(u.id).includes(q),
      )
      .slice(0, 5);
  });

  readonly publicationCountByOwner = computed(() => {
    const counts = new Map<string, number>();
    for (const pub of this.moderation.adminPublications()) {
      const emailKey = pub.owner.trim().toLocaleLowerCase('es');
      counts.set(emailKey, (counts.get(emailKey) ?? 0) + 1);
      if (pub.ownerId !== undefined) {
        const idKey = `id:${pub.ownerId}`;
        counts.set(idKey, (counts.get(idKey) ?? 0) + 1);
      }
    }
    return counts;
  });

  // Dashboard KPIs
  readonly moderationsCount = computed(() => {
    const ov = this.moderation.overview();
    return ov.resolvedReports + ov.suspendedPublications + ov.retiredPublications + ov.suspendedUsers;
  });

  readonly resolvedReportsPercentage = computed(() => {
    const total = this.moderation.reports().length;
    if (total === 0) return 100;
    return Math.round((this.moderation.resolvedReports() / total) * 100);
  });

  // Report triage metrics
  readonly resolvedOnlyReportsCount = computed(
    () => this.moderation.reports().filter((r) => r.status === 'Resuelto').length,
  );
  readonly dismissedReportsCount = computed(
    () => this.moderation.reports().filter((r) => r.status === 'Descartado').length,
  );
  readonly reportSummaryPercentages = computed(() => {
    const total = this.moderation.reports().length;
    if (total === 0) {
      return { pending: 0, dismissed: 0, resolved: 0 };
    }
    const pending = Math.round((this.moderation.pendingReports() / total) * 100);
    const dismissed = Math.round((this.dismissedReportsCount() / total) * 100);
    const resolved = Math.max(0, 100 - pending - dismissed);
    return { pending, dismissed, resolved };
  });

  readonly reportSeverityCounts = computed(() => {
    const counts = { todas: 0, alta: 0, media: 0, baja: 0 };
    for (const report of this.moderation.reports()) {
      counts.todas += 1;
      counts[this.reportSeverity(report)] += 1;
    }
    return counts;
  });

  readonly averageResolutionLabel = computed(() => {
    const durations: number[] = [];
    for (const r of this.moderation.reports()) {
      if (r.resolvedAt && r.reportedAt && r.resolvedAt >= r.reportedAt) {
        durations.push(r.resolvedAt - r.reportedAt);
      }
    }
    if (durations.length === 0) return 'Sin cierres aún';
    const avgMs = durations.reduce((sum, val) => sum + val, 0) / durations.length;
    const mins = Math.max(1, Math.round(avgMs / 60_000));
    if (mins < 60) return `Tiempo medio: ${mins} min`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `Tiempo medio: ${hours} h`;
    return `Tiempo medio: ${Math.round(hours / 24)} d`;
  });

  readonly activeTriageReport = computed<PublicationReport | null>(() => {
    const list = this.reports;
    const selectedId = this.triageReportId();
    if (selectedId) {
      const match =
        list.find((r) => r.id === selectedId) ?? this.moderation.findReport(selectedId);
      if (match) return match;
    }
    return list[0] ?? this.moderation.reports()[0] ?? null;
  });

  // Chart 1: User growth curve computed from real users() registeredAt (fechaCreacion)
  readonly userGrowthChart = computed<GrowthChartData>(() => {
    const users = this.moderation.users();
    const range = this.userChartRange();
    const now = new Date();
    const rawBuckets: { label: string; value: number; newCount: number }[] = [];

    const validTimestamps = users
      .map((u) => u.registeredAt)
      .filter((ts) => Number.isFinite(ts) && ts > 100_000_000_000)
      .sort((a, b) => a - b);

    if (range === 'semester') {
      // 6 monthly buckets ending at current month (or latest user month if newer)
      const latestTs = validTimestamps.length > 0 ? Math.max(now.getTime(), validTimestamps[validTimestamps.length - 1]) : now.getTime();
      const anchor = new Date(latestTs);
      const monthsCount = 6;

      for (let i = monthsCount - 1; i >= 0; i--) {
        const start = new Date(anchor.getFullYear(), anchor.getMonth() - i, 1, 0, 0, 0, 0);
        const end = new Date(anchor.getFullYear(), anchor.getMonth() - i + 1, 0, 23, 59, 59, 999);
        const startTs = start.getTime();
        const endTs = end.getTime();

        const cumulative = validTimestamps.filter((ts) => ts <= endTs).length;
        const added = validTimestamps.filter((ts) => ts >= startTs && ts <= endTs).length;
        rawBuckets.push({
          label: MONTH_SHORT_ES[start.getMonth()],
          value: cumulative,
          newCount: added,
        });
      }
    } else {
      // 4 weekly buckets covering the last 28 days
      const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
      const weekMs = 7 * 24 * 60 * 60 * 1000;

      for (let i = 0; i < 4; i++) {
        const bucketEnd = endOfToday - (3 - i) * weekMs;
        const bucketStart = bucketEnd - weekMs + 1;
        const cumulative = validTimestamps.filter((ts) => ts <= bucketEnd).length;
        const added = validTimestamps.filter((ts) => ts >= bucketStart && ts <= bucketEnd).length;
        rawBuckets.push({
          label: `Sem ${i + 1}`,
          value: cumulative,
          newCount: added,
        });
      }
    }

    const width = 600;
    const height = 220;
    const padLeft = 38;
    const padRight = 22;
    const padTop = 20;
    const padBottom = 34;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const rawMax = Math.max(0, ...rawBuckets.map((b) => b.value));
    const step = rawMax <= 4 ? 1 : rawMax <= 12 ? 3 : Math.ceil(rawMax / 4);
    const maxY = Math.max(step * 4, 4);

    const yTicks: { value: number; y: number }[] = [];
    for (let i = 0; i <= 4; i++) {
      const value = i * step;
      const y = padTop + plotH - (value / maxY) * plotH;
      yTicks.push({ value, y });
    }

    const points: GrowthChartPoint[] = rawBuckets.map((bucket, idx) => {
      const x =
        rawBuckets.length === 1
          ? padLeft + plotW / 2
          : padLeft + (idx / (rawBuckets.length - 1)) * plotW;
      const y = padTop + plotH - (bucket.value / maxY) * plotH;
      return {
        label: bucket.label,
        value: bucket.value,
        newCount: bucket.newCount,
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
      };
    });

    const linePath = this.buildSmoothLinePath(points);
    const baselineY = padTop + plotH;
    const areaPath =
      points.length > 0
        ? `${linePath} L ${points[points.length - 1].x} ${baselineY} L ${points[0].x} ${baselineY} Z`
        : '';

    return { points, linePath, areaPath, yTicks, maxY };
  });

  // Chart 2: Category donut computed from real adminPublications()
  readonly categoryDistribution = computed<{ total: number; slices: CategorySlice[] }>(() => {
    const pubs = this.moderation.adminPublications();
    const total = pubs.length;

    const baseCategories: { category: MaterialCategory; color: string }[] = [
      { category: 'Libros', color: '#FDC425' },
      { category: 'Materiales', color: '#1D4ED8' },
      { category: 'Apuntes', color: '#15803D' },
      { category: 'Equipos', color: '#181E27' },
    ];

    const counts = new Map<MaterialCategory, number>();
    for (const pub of pubs) {
      counts.set(pub.category, (counts.get(pub.category) ?? 0) + 1);
    }

    const otrosCount = counts.get('Otros') ?? 0;
    const ordered =
      otrosCount > 0
        ? [...baseCategories, { category: 'Otros' as MaterialCategory, color: '#785A00' }]
        : baseCategories;

    let accumulatedLength = 0;
    const slices: CategorySlice[] = ordered.map(({ category, color }) => {
      const count = counts.get(category) ?? 0;
      const fraction = total > 0 ? count / total : 0;
      const percentage = total > 0 ? Math.round(fraction * 100) : 0;
      const segmentLength = fraction * DONUT_CIRCUMFERENCE;
      const gap = count > 0 && count < total ? 2 : 0;
      const visibleLength = Math.max(0, segmentLength - gap);
      const dashArray = `${visibleLength.toFixed(2)} ${(DONUT_CIRCUMFERENCE - visibleLength).toFixed(2)}`;
      const dashOffset = -accumulatedLength;
      accumulatedLength += segmentLength;

      return {
        category,
        count,
        percentage,
        color,
        dashArray,
        dashOffset: Math.round(dashOffset * 100) / 100,
      };
    });

    return { total, slices };
  });

  readonly activeCategorySlice = computed<CategorySlice | null>(() => {
    const hovered = this.hoveredCategory();
    if (!hovered) return null;
    return this.categoryDistribution().slices.find((s) => s.category === hovered) ?? null;
  });

  // Chart 3: Activity heatmap computed from real publication & report dates
  readonly activityHeatmap = computed<HeatmapRow[]>(() => {
    const matrix: number[][] = Array.from({ length: 7 }, () => Array(7).fill(0));

    const recordTimestamp = (ts: number | null | undefined) => {
      if (!ts || !Number.isFinite(ts) || ts < 100_000_000_000) return;
      const date = new Date(ts);
      const dayIdx = (date.getDay() + 6) % 7; // Mon=0 .. Sun=6
      const hour = date.getHours();
      let hourIdx = 0;
      if (hour < 10) hourIdx = 0;
      else if (hour < 12) hourIdx = 1;
      else if (hour < 14) hourIdx = 2;
      else if (hour < 16) hourIdx = 3;
      else if (hour < 18) hourIdx = 4;
      else if (hour < 20) hourIdx = 5;
      else hourIdx = 6;
      matrix[dayIdx][hourIdx] += 1;
    };

    for (const pub of this.moderation.adminPublications()) {
      recordTimestamp(pub.publishedAt);
    }
    for (const report of this.moderation.reports()) {
      recordTimestamp(report.reportedAt);
      if (report.resolvedAt) recordTimestamp(report.resolvedAt);
    }
    for (const activity of this.moderation.overview().recentActivity) {
      if (activity.createdAt) {
        const parsed = Date.parse(activity.createdAt);
        if (!Number.isNaN(parsed)) recordTimestamp(parsed);
      }
    }

    const maxCount = Math.max(0, ...matrix.flat());

    return HEATMAP_DAYS.map((day, rIdx) => ({
      day,
      cells: HEATMAP_HOURS.map((hour, cIdx) => {
        const count = matrix[rIdx][cIdx];
        let level: 0 | 1 | 2 | 3 | 4 = 0;
        if (count > 0 && maxCount > 0) {
          const ratio = count / maxCount;
          if (ratio >= 0.8) level = 4;
          else if (ratio >= 0.5) level = 3;
          else if (ratio >= 0.25) level = 2;
          else level = 1;
        }
        return {
          id: `${day}-${hour}`,
          day,
          hour,
          count,
          level,
        };
      }),
    }));
  });

  // Audit timeline computed from real logs() + overview().recentActivity
  readonly allAuditEvents = computed<AuditTimelineEvent[]>(() => {
    const events: AuditTimelineEvent[] = [];
    const seen = new Set<string>();

    for (const entry of this.moderation.logs()) {
      const category = this.classifyAuditCategory(entry.action, '');
      const style = this.auditToneAndIcon(entry.action, category);
      const key = `log-${entry.id}`;
      seen.add(key);
      events.push({
        id: entry.id,
        category,
        action: entry.action,
        actor: entry.admin,
        targetLabel: entry.targetLabel,
        description: entry.description,
        timestamp: entry.createdAt,
        tone: style.tone,
        icon: style.icon,
      });
    }

    for (const item of this.moderation.overview().recentActivity) {
      const parsedTs = item.createdAt ? Date.parse(item.createdAt) : Date.now();
      const timestamp = Number.isNaN(parsedTs) ? Date.now() : parsedTs;
      const category = this.classifyAuditCategory(item.action, item.type);
      const style = this.auditToneAndIcon(item.action, category);
      const key = `act-${item.id}-${item.action}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({
        id: item.id,
        category,
        action: item.action,
        actor: item.actor,
        targetLabel: item.targetLabel,
        description: item.description,
        timestamp,
        tone: style.tone,
        icon: style.icon,
      });
    }

    return events.sort((a, b) => b.timestamp - a.timestamp);
  });

  readonly auditCounts = computed(() => {
    const all = this.allAuditEvents();
    return {
      todos: all.length,
      publicaciones: all.filter((e) => e.category === 'publicaciones').length,
      reportes: all.filter((e) => e.category === 'reportes').length,
      usuarios: all.filter((e) => e.category === 'usuarios').length,
    };
  });

  readonly filteredAuditEvents = computed(() => {
    const typeFilter = this.auditTypeFilter();
    const q = this.auditSearch().trim().toLocaleLowerCase('es');
    return this.allAuditEvents().filter((event) => {
      const okType = typeFilter === 'todos' || event.category === typeFilter;
      const okSearch =
        !q ||
        `${event.id} ${event.action} ${event.actor} ${event.targetLabel} ${event.description}`
          .toLocaleLowerCase('es')
          .includes(q);
      return okType && okSearch;
    });
  });

  readonly groupedAuditTimeline = computed<AuditTimelineGroup[]>(() => {
    const events = this.filteredAuditEvents();
    const groupsMap = new Map<string, AuditTimelineGroup>();
    const now = new Date();
    const todayKey = this.toCalendarKey(now);
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = this.toCalendarKey(yesterday);

    for (const event of events) {
      const date = new Date(event.timestamp);
      const key = this.toCalendarKey(date);
      let group = groupsMap.get(key);
      if (!group) {
        const formatted = this.formatDate(event.timestamp);
        const label =
          key === todayKey
            ? `Hoy · ${formatted}`
            : key === yesterdayKey
              ? `Ayer · ${formatted}`
              : formatted;
        group = { key, label, events: [] };
        groupsMap.set(key, group);
      }
      group.events.push(event);
    }

    return Array.from(groupsMap.values());
  });

  readonly lastSyncLabel = computed(() => {
    const ts = this.lastSyncTimestamp();
    return new Intl.DateTimeFormat('es-PE', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(ts);
  });

  constructor() {
    if (this.router.url.includes('/reportes')) {
      this.section.set('reports');
    }

    afterNextRender(() => {
      if (!isPlatformBrowser(this.platformId)) return;
      this.refreshAllAdminData();
    });
  }

  get adminName(): string {
    return this.auth.currentUser()?.email || 'Administrador UPN';
  }

  get adminInitials(): string {
    const email = this.auth.currentUser()?.email;
    return email ? email.slice(0, 2).toUpperCase() : 'AD';
  }

  get heading(): string {
    switch (this.section()) {
      case 'dashboard':
        return 'Panel general';
      case 'publications':
        return 'Publicaciones';
      case 'reports':
        return 'Centro de triaje';
      case 'users':
        return 'Usuarios';
      case 'history':
        return 'Historial de auditoría';
    }
  }

  get publications(): MarketplaceMaterial[] {
    const query = this.publicationSearch().trim().toLocaleLowerCase('es');
    const career = this.publicationCareerFilter();
    const dateFilter = this.publicationDateFilter();
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    return this.moderation.adminPublications().filter((material) => {
      const status = material.backendStatus ?? 'DISPONIBLE';
      const matchesFilter =
        this.publicationFilter() === 'Todas' ||
        (this.publicationFilter() === 'Activas' &&
          (status === 'DISPONIBLE' || status === 'EN_NEGOCIACION')) ||
        (this.publicationFilter() === 'Suspendidas' && status === 'SUSPENDIDO') ||
        (this.publicationFilter() === 'Retiradas' &&
          (status === 'RETIRADA' || status === 'TRANSFERIDO'));

      const matchesCareer = career === 'todas' || material.career === career;

      let matchesDate = true;
      if (dateFilter !== 'todas' && material.publishedAt > 100_000_000_000) {
        if (dateFilter === 'hoy') {
          matchesDate = material.publishedAt >= startOfToday.getTime();
        } else if (dateFilter === 'semana') {
          matchesDate = now - material.publishedAt <= 7 * 24 * 60 * 60 * 1000;
        } else if (dateFilter === 'mes') {
          matchesDate = now - material.publishedAt <= 30 * 24 * 60 * 60 * 1000;
        }
      }

      const matchesText =
        !query ||
        `${material.id} ${material.title} ${material.owner} ${material.category} ${material.career} ${status}`
          .toLocaleLowerCase('es')
          .includes(query);

      return matchesFilter && matchesCareer && matchesDate && matchesText;
    });
  }

  get reports(): PublicationReport[] {
    const query = this.reportSearch().trim().toLocaleLowerCase('es');
    const severityFilter = this.reportSeverityFilter();

    return this.moderation.reports().filter((report) => {
      const matchesTab =
        this.reportFilter() === 'Todas' ||
        (this.reportFilter() === 'Pendientes' && report.status === 'Pendiente') ||
        (this.reportFilter() === 'Resueltas' &&
          (report.status === 'Resuelto' || report.status === 'Descartado'));
      const matchesSeverity =
        severityFilter === 'todas' || this.reportSeverity(report) === severityFilter;
      const matchesText =
        !query ||
        `${report.id} ${report.publicationTitle} ${report.reporter} ${report.reason} ${report.ownerEmail}`
          .toLocaleLowerCase('es')
          .includes(query);
      return matchesTab && matchesSeverity && matchesText;
    });
  }

  get filteredUsers(): AdminUser[] {
    const query = this.userSearch().trim().toLocaleLowerCase('es');
    const roleFilter = this.userRoleFilter();

    return this.moderation.users().filter((user) => {
      const isAdmin = user.rol === 'ADMIN' || user.rol === 'ADMIN_AUDITOR';
      const matchesTab =
        roleFilter === 'todos' ||
        (roleFilter === 'estudiante' && !isAdmin) ||
        (roleFilter === 'admin' && isAdmin) ||
        (roleFilter === 'suspendido' && user.estado === 'SUSPENDIDO');

      const matchesText =
        !query ||
        `${user.id} ${user.fullName} ${user.email} ${user.roleLabel} ${user.statusLabel}`
          .toLocaleLowerCase('es')
          .includes(query);
      return matchesTab && matchesText;
    });
  }

  selectSection(section: AdminSection): void {
    this.section.set(section);
    this.notice.set('');
    this.isMobileMenuOpen.set(false);
    if (!isPlatformBrowser(this.platformId)) return;

    if (section === 'dashboard' || section === 'history') {
      this.moderation.loadAdminOverview().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
    if (section === 'publications' || section === 'dashboard' || section === 'users') {
      this.moderation.loadAdminPublications().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
    if (section === 'reports' || section === 'dashboard') {
      this.moderation.loadAdminReports(true).pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
    if (section === 'users' || section === 'dashboard') {
      this.moderation.loadAdminUsers().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
  }

  refreshAllAdminData(): void {
    this.lastSyncTimestamp.set(Date.now());
    this.moderation.loadAdminOverview().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminPublications().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminReports(true).pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminUsers().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
  }

  updateReportSearch(event: Event): void {
    this.reportSearch.set((event.target as HTMLInputElement).value);
  }

  updateReportStatusSelect(event: Event): void {
    const val = (event.target as HTMLSelectElement).value as ReportFilter;
    this.reportFilter.set(val);
  }

  updatePublicationSearch(event: Event): void {
    this.publicationSearch.set((event.target as HTMLInputElement).value);
    this.showPubSuggestions.set(true);
  }

  pickPublicationSuggestion(title: string): void {
    this.publicationSearch.set(title);
    this.showPubSuggestions.set(false);
  }

  updatePublicationCareer(event: Event): void {
    this.publicationCareerFilter.set((event.target as HTMLSelectElement).value);
  }

  updatePublicationDate(event: Event): void {
    this.publicationDateFilter.set((event.target as HTMLSelectElement).value as PublicationDateFilter);
  }

  resetPublicationFilters(): void {
    this.publicationFilter.set('Todas');
    this.publicationCareerFilter.set('todas');
    this.publicationDateFilter.set('todas');
    this.publicationSearch.set('');
    this.showPubSuggestions.set(false);
  }

  updateUserSearch(event: Event): void {
    this.userSearch.set((event.target as HTMLInputElement).value);
    this.showUserSuggestions.set(true);
  }

  pickUserSuggestion(name: string): void {
    this.userSearch.set(name);
    this.showUserSuggestions.set(false);
  }

  updateAuditSearch(event: Event): void {
    this.auditSearch.set((event.target as HTMLInputElement).value);
  }

  updateTriageAuditNote(event: Event): void {
    this.triageAuditNote.set((event.target as HTMLTextAreaElement).value);
  }

  selectTriageReport(report: PublicationReport): void {
    this.triageReportId.set(report.id);
    this.triageAuditNote.set('');
  }

  backendStatusLabel(status: BackendPublicationStatus | string | undefined): string {
    switch (status) {
      case 'DISPONIBLE':
        return 'Activa';
      case 'EN_NEGOCIACION':
        return 'En negociación';
      case 'SUSPENDIDO':
        return 'Suspendida';
      case 'RETIRADA':
        return 'Retirada';
      case 'TRANSFERIDO':
        return 'Transferida';
      default:
        return status || 'Activa';
    }
  }

  backendStatusClass(status: BackendPublicationStatus | string | undefined): string {
    switch (status) {
      case 'DISPONIBLE':
        return 'tone-success';
      case 'EN_NEGOCIACION':
        return 'tone-info';
      case 'SUSPENDIDO':
        return 'tone-warning';
      case 'RETIRADA':
        return 'tone-error';
      case 'TRANSFERIDO':
        return 'tone-neutral';
      default:
        return 'tone-neutral';
    }
  }

  categoryToneClass(category: MaterialCategory | string): string {
    switch (category) {
      case 'Libros':
        return 'tone-info';
      case 'Materiales':
        return 'tone-warning';
      case 'Apuntes':
        return 'tone-success';
      default:
        return 'tone-neutral';
    }
  }

  reportSeverity(report: PublicationReport): ReportSeverityLevel {
    const reason = report.reason.toLocaleLowerCase('es');
    if (
      reason.includes('inapropiado') ||
      reason.includes('estafa') ||
      reason.includes('fraude') ||
      reason.includes('ofensivo') ||
      reason.includes('prohibido') ||
      reason.includes('acoso') ||
      reason.includes('peligro')
    ) {
      return 'alta';
    }
    if (
      reason.includes('categoría') ||
      reason.includes('categoria') ||
      reason.includes('duplicad') ||
      reason.includes('error') ||
      reason.includes('menor')
    ) {
      return 'baja';
    }
    return report.status === 'Pendiente' ? 'media' : 'baja';
  }

  reportSeverityLabel(severity: ReportSeverityLevel): string {
    switch (severity) {
      case 'alta':
        return 'Gravedad Alta';
      case 'media':
        return 'Gravedad Media';
      case 'baja':
        return 'Gravedad Baja';
    }
  }

  reportSeverityClass(severity: ReportSeverityLevel): string {
    switch (severity) {
      case 'alta':
        return 'tone-error';
      case 'media':
        return 'tone-warning';
      case 'baja':
        return 'tone-neutral';
    }
  }

  reportStatusClass(status: ReportStatus): string {
    switch (status) {
      case 'Pendiente':
        return 'tone-warning';
      case 'Resuelto':
        return 'tone-success';
      case 'Descartado':
        return 'tone-neutral';
    }
  }

  userStatusClass(estado: string): string {
    if (estado === 'ACTIVO') return 'tone-success';
    if (estado === 'SUSPENDIDO') return 'tone-error';
    return 'tone-neutral';
  }

  userInitials(user: AdminUser): string {
    const parts = user.fullName.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return user.fullName.slice(0, 2).toUpperCase() || 'UP';
  }

  userPublicationsCount(user: AdminUser): number {
    const map = this.publicationCountByOwner();
    const byId = map.get(`id:${user.id}`);
    if (byId !== undefined) return byId;
    return map.get(user.email.trim().toLocaleLowerCase('es')) ?? 0;
  }

  openLightbox(images: string[] | undefined, title: string, event?: Event): void {
    event?.stopPropagation();
    if (!images?.length) return;
    this.lightboxImages.set(images);
    this.lightboxTitle.set(title);
  }

  closeLightbox(): void {
    this.lightboxImages.set([]);
    this.lightboxTitle.set('');
  }

  showMaterial(material: MarketplaceMaterial): void {
    this.selectedMaterial.set(material);
  }

  openReport(report: PublicationReport): void {
    const fresh = this.moderation.findReport(report.id) ?? report;
    this.triageReportId.set(fresh.id);
    this.selectedReport.set(fresh);
    this.section.set('reports');
  }

  inspectReportInTriage(report: PublicationReport): void {
    const fresh = this.moderation.findReport(report.id) ?? report;
    this.triageReportId.set(fresh.id);
    this.section.set('reports');
  }

  showUser(user: AdminUser): void {
    this.selectedUser.set(user);
  }

  requestSuspendPublication(material: MarketplaceMaterial): void {
    this.confirmation.set({
      type: 'suspendPublication',
      id: Number(material.id),
      label: material.title,
    });
  }

  requestRetirePublication(material: MarketplaceMaterial): void {
    this.confirmation.set({
      type: 'retirePublication',
      id: Number(material.id),
      label: material.title,
    });
  }

  requestRetireReportedPublication(report: PublicationReport): void {
    this.confirmation.set({
      type: 'retirePublication',
      id: report.publicationId,
      label: report.publicationTitle,
    });
  }

  requestToggleUser(user: AdminUser): void {
    this.confirmation.set({
      type: 'toggleUser',
      id: user.id,
      label: user.email,
      currentStatus: user.estado,
    });
  }

  activatePublication(pubId: number | string): void {
    const id = Number(pubId);
    if (!Number.isFinite(id) || id <= 0 || this.busy()) return;
    this.busy.set(true);
    this.moderation
      .activatePublicationByAdmin(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.busy.set(false);
          this.notice.set(
            `Publicación #${res.id} (“${res.titulo}”) reactivada en estado DISPONIBLE.`,
          );
          this.syncAfterMutation();
          if (this.selectedMaterial()?.id === String(id)) {
            this.selectedMaterial.set(this.moderation.findPublicationById(String(id)) ?? null);
          }
          if (this.selectedReport()?.publicationId === id) {
            this.selectedReport.update((r) =>
              r ? { ...r, publicationStatus: 'DISPONIBLE' } : null,
            );
          }
        },
        error: (err: HttpErrorResponse) => {
          this.busy.set(false);
          this.notice.set(
            (err.error?.message as string | undefined) || 'No se pudo reactivar la publicación.',
          );
        },
      });
  }

  suspendReportedPublication(report: PublicationReport): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.moderation
      .suspendPublicationByAdmin(report.publicationId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          this.busy.set(false);
          this.notice.set(
            `Publicación #${res.idPublicacion} suspendida (${res.estadoPublicacion}). Reportes atendidos: ${res.reportesAtendidos}.`,
          );
          this.selectedReport.set(null);
          this.triageAuditNote.set('');
          this.syncAfterMutation();
        },
        error: (err: HttpErrorResponse) => {
          this.busy.set(false);
          this.notice.set(
            (err.error?.message as string | undefined) ||
              'No se pudo suspender la publicación reportada.',
          );
        },
      });
  }

  dismissReport(report: PublicationReport): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.moderation
      .dismissReportByAdmin(report.reportId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.notice.set(`Reporte ${report.id} desestimado correctamente.`);
          this.selectedReport.set(null);
          this.triageAuditNote.set('');
          this.syncAfterMutation();
        },
        error: (err: HttpErrorResponse) => {
          this.busy.set(false);
          this.notice.set(
            (err.error?.message as string | undefined) || 'No se pudo desestimar el reporte.',
          );
        },
      });
  }

  confirmAction(): void {
    const pending = this.confirmation();
    if (!pending || this.busy()) return;

    this.busy.set(true);
    if (pending.type === 'suspendPublication') {
      this.moderation
        .suspendPublicationByAdmin(pending.id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.selectedMaterial.set(null);
            this.notice.set(
              `Publicación #${res.idPublicacion} suspendida correctamente (${res.reportesAtendidos} reportes atendidos).`,
            );
            this.syncAfterMutation();
          },
          error: (err: HttpErrorResponse) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.notice.set(
              (err.error?.message as string | undefined) || 'No se pudo suspender la publicación.',
            );
          },
        });
    } else if (pending.type === 'retirePublication') {
      this.moderation
        .retirePublicationByAdmin(pending.id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.selectedMaterial.set(null);
            this.selectedReport.set(null);
            this.notice.set(`Publicación #${res.id} retirada del catálogo público.`);
            this.syncAfterMutation();
          },
          error: (err: HttpErrorResponse) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.notice.set(
              (err.error?.message as string | undefined) || 'No se pudo retirar la publicación.',
            );
          },
        });
    } else {
      this.moderation
        .toggleUserStatusByAdmin(pending.id)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          next: (res) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.selectedUser.set(null);
            this.notice.set(
              `Cuenta ${res.correoInstitucional} actualizada a estado ${res.estado}.`,
            );
            this.syncAfterMutation();
          },
          error: (err: HttpErrorResponse) => {
            this.busy.set(false);
            this.confirmation.set(null);
            this.notice.set(
              (err.error?.message as string | undefined) ||
                'No se pudo actualizar el estado del usuario.',
            );
          },
        });
    }
  }

  closeDialogs(): void {
    this.confirmation.set(null);
    this.selectedReport.set(null);
    this.selectedMaterial.set(null);
    this.selectedUser.set(null);
  }

  isProtectedAdmin(user: AdminUser): boolean {
    const currentEmail = this.auth.currentUser()?.email?.toLowerCase();
    return user.rol === 'ADMIN' || (Boolean(currentEmail) && user.email.toLowerCase() === currentEmail);
  }

  truncate(text: string | null | undefined, max = 72): string {
    if (!text) return '';
    const trimmed = text.trim();
    return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
  }

  formatDate(timestamp: number | null | undefined): string {
    if (!timestamp || timestamp < 100_000_000_000) return '—';
    return new Intl.DateTimeFormat('es-PE', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(timestamp);
  }

  formatIsoDateTime(iso: string | null | undefined): string {
    if (!iso) return '—';
    const parsed = Date.parse(iso);
    if (Number.isNaN(parsed)) return '—';
    return this.formatDateTime(parsed);
  }

  formatDateTime(timestamp: number | null | undefined): string {
    if (!timestamp || timestamp < 100_000_000_000) return '—';
    return new Intl.DateTimeFormat('es-PE', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(timestamp);
  }

  formatTimeSeconds(timestamp: number | null | undefined): string {
    if (!timestamp || timestamp < 100_000_000_000) return '—';
    return new Intl.DateTimeFormat('es-PE', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(timestamp);
  }

  private buildSmoothLinePath(points: GrowthChartPoint[]): string {
    if (points.length === 0) return '';
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i];
      const p1 = points[i + 1];
      const cx = (p0.x + p1.x) / 2;
      d += ` C ${cx.toFixed(1)} ${p0.y}, ${cx.toFixed(1)} ${p1.y}, ${p1.x} ${p1.y}`;
    }
    return d;
  }

  private classifyAuditCategory(
    action: string,
    rawType: string,
  ): 'publicaciones' | 'reportes' | 'usuarios' {
    const combined = `${action} ${rawType}`.toLocaleLowerCase('es');
    if (combined.includes('usuario') || combined.includes('permiso') || combined.includes('cuenta')) {
      return 'usuarios';
    }
    if (combined.includes('reporte') || combined.includes('denuncia') || combined.includes('desestim')) {
      return 'reportes';
    }
    return 'publicaciones';
  }

  private auditToneAndIcon(
    action: string,
    category: 'publicaciones' | 'reportes' | 'usuarios',
  ): { tone: 'warning' | 'success' | 'info' | 'error'; icon: string } {
    const lower = action.toLocaleLowerCase('es');
    if (lower.includes('retirad') || lower.includes('eliminad')) {
      return { tone: 'error', icon: 'gavel' };
    }
    if (lower.includes('suspendid') || lower.includes('ocultad')) {
      return { tone: 'warning', icon: 'visibility_off' };
    }
    if (
      lower.includes('reactiv') ||
      lower.includes('resuelt') ||
      lower.includes('atendid') ||
      lower.includes('complet') ||
      lower.includes('desestim')
    ) {
      return { tone: 'success', icon: 'check_circle' };
    }
    if (category === 'usuarios') {
      return { tone: 'info', icon: 'admin_panel_settings' };
    }
    if (category === 'reportes') {
      return { tone: 'warning', icon: 'flag' };
    }
    return { tone: 'info', icon: 'inventory_2' };
  }

  private toCalendarKey(date: Date): string {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  private syncAfterMutation(): void {
    this.lastSyncTimestamp.set(Date.now());
    this.moderation.loadAdminOverview().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminPublications().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminReports(true).pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.moderation.loadAdminUsers().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    this.publicationService
      .getPublications({ page: 0, size: 50 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }
}
