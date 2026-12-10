"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@/components/auth/AuthProvider";
import { TRACK_COLS } from "@/lib/constants";
import { analysisSessionExpired, mergeFollowedRunIds } from "@/lib/run-polling";
import {
  ANALYSIS_SESSION_STORAGE_KEY,
  WORKSPACE_FOLDER_STORAGE_KEY,
  WORKSPACE_ORGANIZATION_STORAGE_KEY,
  WORKSPACE_PROJECT_STORAGE_KEY,
} from "@/lib/workspace-session";
import {
  WORKSPACE_FILTERS_BY_PROJECT_KEY,
  filtersForProject,
  parseFiltersByProject,
  withProjectFilters,
} from "@/lib/workspace-filters";
import {
  DEFAULT_WORKSPACE_PROFILE,
  loadWorkspaceProfile,
  saveWorkspaceProfile as saveWorkspaceProfileLocal,
} from "@/lib/workspace-profile";
import type {
  FolderAnalysisJobRow,
  IngestionRunRow,
  ResearchFolderRow,
  WorkspaceOrganizationRow,
  WorkspaceProjectRow,
} from "@/types/database";
import type { ProjectAnalysisProfile, WorkspaceProfile } from "@/types/workspace";

interface AnalysisSession {
  runIds: string[];
  folderJobId?: string | null;
  folderId?: string | null;
  sourceKind: string;
  folder: string;
  minimized: boolean;
  startedAt: string;
}

interface WorkspaceContextValue {
  profile: WorkspaceProfile;
  hydrated: boolean;
  /**
   * The profile is the one saved with the account, not this browser's copy
   * while it loads. A change made before then would be saved over the
   * account's profile, so account-wide settings (pinned chats) wait for it.
   */
  profileFromAccount: boolean;
  workspaceLoading: boolean;
  workspaceLoadError: string | null;
  analysisSession: AnalysisSession | null;
  organizations: WorkspaceOrganizationRow[];
  projects: WorkspaceProjectRow[];
  allProjects: WorkspaceProjectRow[];
  folders: ResearchFolderRow[];
  allFolders: ResearchFolderRow[];
  currentOrganization: WorkspaceOrganizationRow | null;
  currentProject: WorkspaceProjectRow | null;
  /**
   * The open repository is someone else's, shared with every account
   * (shared-repositories.ts): its papers can be read and asked about, not
   * changed. Upload, rename, move, delete and category edits are hidden.
   */
  currentProjectReadOnly: boolean;
  selectedOrganizationId: string | null;
  selectedProjectId: string | null;
  selectedFolderId: string;
  selectedYears: string[];
  selectedTracks: string[];
  searchQuery: string;
  /** The repository whose saved filters are loaded (undefined until the first load). */
  filtersLoadedFor: string | null | undefined;
  hasActiveProject: boolean;
  updateProfile: (updates: Partial<WorkspaceProfile>) => void;
  resetProfile: () => void;
  startAnalysisSession: (
    runs: Array<Pick<IngestionRunRow, "id">>,
    options?: {
      sourceKind?: string;
      folder?: string;
      folderId?: string | null;
      folderJob?: FolderAnalysisJobRow | null;
    }
  ) => void;
  setAnalysisMinimized: (minimized: boolean) => void;
  removeAnalysisRunIds: (runIds: string[]) => void;
  clearAnalysisSession: () => void;
  setSelectedOrganizationId: (organizationId: string | null) => void;
  setSelectedProjectId: (projectId: string | null) => void;
  setSelectedFolderId: (folderId: string) => void;
  setSelectedYears: (years: string[]) => void;
  setSelectedTracks: (tracks: string[]) => void;
  setSearchQuery: (searchQuery: string) => void;
  resetWorkspaceFilters: () => void;
  refreshOrganizations: () => Promise<void>;
  refreshAllProjects: () => Promise<void>;
  refreshProjects: (organizationId?: string | null) => Promise<void>;
  refreshFolders: () => Promise<void>;
  createOrganization: (
    name: string,
    type: WorkspaceOrganizationRow["type"]
  ) => Promise<WorkspaceOrganizationRow>;
  createProject: (
    name: string,
    options?: {
      organizationId?: string | null;
      description?: string | null;
      analysisProfile?: ProjectAnalysisProfile;
    }
  ) => Promise<WorkspaceProjectRow>;
  updateProjectAnalysisProfile: (
    projectId: string,
    analysisProfile: ProjectAnalysisProfile
  ) => Promise<WorkspaceProjectRow>;
  createFolder: (folderName: string) => Promise<ResearchFolderRow>;
  /** Renames a repository; a description, when given, is saved with it. */
  renameProject: (projectId: string, name: string, description?: string | null) => Promise<WorkspaceProjectRow>;
  renameFolder: (folderId: string, name: string) => Promise<ResearchFolderRow>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(
  undefined
);

function sortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((left, right) => left.name.localeCompare(right.name));
}

const WORKSPACE_REFRESH_COOLDOWN_MS = 1500;

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const {
    hydrated: authHydrated,
    session,
    user,
    profile: authProfile,
    saveWorkspaceProfile: saveWorkspaceProfileRemote,
  } = useAuth();
  const [profile, setProfile] = useState(DEFAULT_WORKSPACE_PROFILE);
  const [profileFromAccount, setProfileFromAccount] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [analysisSession, setAnalysisSession] = useState<AnalysisSession | null>(null);
  const [organizations, setOrganizations] = useState<WorkspaceOrganizationRow[]>([]);
  const [projects, setProjects] = useState<WorkspaceProjectRow[]>([]);
  const [allProjects, setAllProjects] = useState<WorkspaceProjectRow[]>([]);
  const [allProjectsLoading, setAllProjectsLoading] = useState(false);
  const [allProjectsLoadAttempted, setAllProjectsLoadAttempted] = useState(false);
  const [workspaceLoadError, setWorkspaceLoadError] = useState<string | null>(null);
  const [folders, setFolders] = useState<ResearchFolderRow[]>([]);
  const [allFolders, setAllFolders] = useState<ResearchFolderRow[]>([]);
  const [selectedOrganizationIdState, setSelectedOrganizationIdState] =
    useState<string | null>(null);
  const [selectedProjectIdState, setSelectedProjectIdState] =
    useState<string | null>(null);
  const [selectedFolderId, setSelectedFolderIdState] = useState("all");
  const [selectedYears, setSelectedYearsState] = useState<string[]>([]);
  const [selectedTracks, setSelectedTracksState] = useState<string[]>([...TRACK_COLS]);
  const [searchQuery, setSearchQueryState] = useState("");
  // The repository the filters above belong to; undefined until restored.
  const [filtersProjectId, setFiltersProjectId] = useState<string | null | undefined>(undefined);
  const loadedKeyRef = useRef<string | null>(null);
  const profileDirtyRef = useRef(false);
  const cachedWorkspaceRef = useRef<{
    organizationId: string | null;
    projectId: string | null;
  }>({
    organizationId: null,
    projectId: null,
  });
  const organizationsRequestRef = useRef<Promise<void> | null>(null);
  const projectsRequestRef = useRef<{
    key: string | null;
    startedAt: number;
    promise: Promise<void> | null;
  }>({
    key: null,
    startedAt: 0,
    promise: null,
  });
  const allProjectsRequestRef = useRef<{
    startedAt: number;
    promise: Promise<void> | null;
  }>({
    startedAt: 0,
    promise: null,
  });
  const foldersRequestRef = useRef<{
    key: string | null;
    startedAt: number;
    promise: Promise<void> | null;
  }>({
    key: null,
    startedAt: 0,
    promise: null,
  });
  const allFoldersRequestRef = useRef<{
    startedAt: number;
    promise: Promise<void> | null;
  }>({
    startedAt: 0,
    promise: null,
  });
  // One request for the account's repositories, and one for its folders, at a
  // time. Every page asked for this repository group's projects and for all
  // projects at the same moment, and the same for folders - four requests where
  // two give the same rows (docs/32, 3.2). The scoped lists are filtered here.
  const projectListRef = useRef<Promise<WorkspaceProjectRow[]> | null>(null);
  const folderListRef = useRef<Promise<ResearchFolderRow[]> | null>(null);
  const fetchProjectList = useCallback((accessToken: string): Promise<WorkspaceProjectRow[]> => {
    if (projectListRef.current) return projectListRef.current;
    const request = (async () => {
      const response = await fetch("/api/workspace/projects", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const payload = (await response.json()) as { projects?: WorkspaceProjectRow[]; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Failed to load projects.");
      return payload.projects ?? [];
    })();
    projectListRef.current = request;
    void request.finally(() => {
      if (projectListRef.current === request) projectListRef.current = null;
    }).catch(() => undefined);
    return request;
  }, []);
  const fetchFolderList = useCallback((accessToken: string): Promise<ResearchFolderRow[]> => {
    if (folderListRef.current) return folderListRef.current;
    const request = (async () => {
      const response = await fetch("/api/workspace/folders", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const payload = (await response.json()) as { folders?: ResearchFolderRow[]; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "Failed to load workspace folders.");
      return payload.folders ?? [];
    })();
    folderListRef.current = request;
    void request.finally(() => {
      if (folderListRef.current === request) folderListRef.current = null;
    }).catch(() => undefined);
    return request;
  }, []);

  useEffect(() => {
    if (!authHydrated) {
      return;
    }

    if (user) {
      const remoteProfile = authProfile?.workspace_profile
        ? {
            ...DEFAULT_WORKSPACE_PROFILE,
            ...authProfile.workspace_profile,
            analysisHistoryHiddenByProject:
              authProfile.workspace_profile.analysisHistoryHiddenByProject &&
              typeof authProfile.workspace_profile.analysisHistoryHiddenByProject ===
                "object"
                ? authProfile.workspace_profile.analysisHistoryHiddenByProject
                : DEFAULT_WORKSPACE_PROFILE.analysisHistoryHiddenByProject,
            projectCorpusTopicCacheByProject:
              authProfile.workspace_profile.projectCorpusTopicCacheByProject &&
              typeof authProfile.workspace_profile
                .projectCorpusTopicCacheByProject === "object"
                ? authProfile.workspace_profile.projectCorpusTopicCacheByProject
                : DEFAULT_WORKSPACE_PROFILE.projectCorpusTopicCacheByProject,
            desiredOutputs:
              authProfile.workspace_profile.desiredOutputs &&
              authProfile.workspace_profile.desiredOutputs.length > 0
                ? authProfile.workspace_profile.desiredOutputs
                : DEFAULT_WORKSPACE_PROFILE.desiredOutputs,
          }
        : loadWorkspaceProfile();

      const nextKey = `${user.id}:${authProfile?.updated_at ?? "local"}`;
      if (loadedKeyRef.current !== nextKey) {
        loadedKeyRef.current = nextKey;
        // Remote profile hydration is not a local edit and must never start
        // the persistence effect below.
        profileDirtyRef.current = false;
        setProfile(remoteProfile);
      }
      // The account's profile has loaded, saved before or not: a change now
      // cannot overwrite something the account holds but this page has not read.
      setProfileFromAccount(Boolean(authProfile));

      setHydrated(true);
      return;
    }

    loadedKeyRef.current = "anonymous";
    profileDirtyRef.current = false;
    setProfileFromAccount(false);
    setProfile(loadWorkspaceProfile());
    setOrganizations([]);
    setProjects([]);
    setAllProjects([]);
    setFolders([]);
    setAllFolders([]);
    setAnalysisSession(null);
    setSelectedOrganizationIdState(null);
    setSelectedProjectIdState(null);
    setSelectedFolderIdState("all");
    setHydrated(true);
  }, [authHydrated, authProfile, user]);

  useEffect(() => {
    setAllProjectsLoadAttempted(false);
    setAllProjectsLoading(false);
    setWorkspaceLoadError(null);
    setProjects([]);
    setAllProjects([]);
  }, [user?.id]);

  useEffect(() => {
    if (!hydrated) {
      return;
    }

    saveWorkspaceProfileLocal(profile);
  }, [hydrated, profile]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const savedFolderId =
      window.localStorage.getItem(WORKSPACE_FOLDER_STORAGE_KEY) ?? "all";
    const savedOrganizationId =
      window.localStorage.getItem(WORKSPACE_ORGANIZATION_STORAGE_KEY) ?? null;
    const savedProjectId =
      window.localStorage.getItem(WORKSPACE_PROJECT_STORAGE_KEY) ?? null;

    cachedWorkspaceRef.current = {
      organizationId: savedOrganizationId,
      projectId: savedProjectId,
    };

    setSelectedFolderIdState(savedFolderId);
    setSelectedOrganizationIdState(savedOrganizationId);
    setSelectedProjectIdState(savedProjectId);

    try {
      const raw = window.localStorage.getItem(ANALYSIS_SESSION_STORAGE_KEY);
      if (!raw) {
        return;
      }

      const parsed = JSON.parse(raw) as AnalysisSession;
      if (analysisSessionExpired(parsed.startedAt)) {
        window.localStorage.removeItem(ANALYSIS_SESSION_STORAGE_KEY);
      } else if (Array.isArray(parsed.runIds) && parsed.runIds.length > 0) {
        setAnalysisSession(parsed);
      }
    } catch {
      // Ignore invalid cached analysis state.
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    cachedWorkspaceRef.current.organizationId = selectedOrganizationIdState;
    if (selectedOrganizationIdState) {
      window.localStorage.setItem(
        WORKSPACE_ORGANIZATION_STORAGE_KEY,
        selectedOrganizationIdState
      );
    } else {
      window.localStorage.removeItem(WORKSPACE_ORGANIZATION_STORAGE_KEY);
    }
  }, [selectedOrganizationIdState]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    cachedWorkspaceRef.current.projectId = selectedProjectIdState;
    if (selectedProjectIdState) {
      window.localStorage.setItem(
        WORKSPACE_PROJECT_STORAGE_KEY,
        selectedProjectIdState
      );
    } else {
      window.localStorage.removeItem(WORKSPACE_PROJECT_STORAGE_KEY);
    }
  }, [selectedProjectIdState]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    window.localStorage.setItem(WORKSPACE_FOLDER_STORAGE_KEY, selectedFolderId);
  }, [selectedFolderId]);

  // Filters belong to a repository. When the repository changes, its own
  // filters come back (or none), set in the same render as the repository
  // they belong to, so the save below never files one repository's filters
  // under another.
  useEffect(() => {
    if (filtersProjectId !== undefined && filtersProjectId === selectedProjectIdState) {
      return;
    }
    let store: ReturnType<typeof parseFiltersByProject> = {};
    try {
      store = parseFiltersByProject(window.localStorage.getItem(WORKSPACE_FILTERS_BY_PROJECT_KEY));
    } catch {
      // Storage can be unavailable; the defaults apply.
    }
    const filters = filtersForProject(store, selectedProjectIdState);
    setSelectedYearsState(filters.selectedYears);
    setSelectedTracksState(filters.selectedTracks);
    setSearchQueryState(filters.searchQuery);
    setFiltersProjectId(selectedProjectIdState);
  }, [filtersProjectId, selectedProjectIdState]);

  useEffect(() => {
    if (filtersProjectId === undefined) {
      return;
    }
    try {
      const store = parseFiltersByProject(window.localStorage.getItem(WORKSPACE_FILTERS_BY_PROJECT_KEY));
      window.localStorage.setItem(
        WORKSPACE_FILTERS_BY_PROJECT_KEY,
        JSON.stringify(withProjectFilters(store, filtersProjectId, { selectedYears, selectedTracks, searchQuery }))
      );
    } catch {
      // Remembering filters is a convenience; nothing depends on it.
    }
  }, [filtersProjectId, searchQuery, selectedTracks, selectedYears]);

  const refreshOrganizations = useCallback(async () => {
    if (!user || !session?.access_token) {
      setOrganizations([]);
      setSelectedOrganizationIdState(null);
      return;
    }

    if (organizationsRequestRef.current) {
      return organizationsRequestRef.current;
    }

    const request = (async () => {
      const response = await fetch("/api/workspace/organizations", {
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });

      const payload = (await response.json()) as {
        organizations?: WorkspaceOrganizationRow[];
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to load workspaces.");
      }

      const nextOrganizations = sortByName(payload.organizations ?? []);
      setOrganizations(nextOrganizations);
      setSelectedOrganizationIdState((current) => {
        const preferredOrganizationId =
          current ?? cachedWorkspaceRef.current.organizationId;
        if (
          preferredOrganizationId &&
          nextOrganizations.some(
            (organization) => organization.id === preferredOrganizationId
          )
        ) {
          return preferredOrganizationId;
        }
        return nextOrganizations[0]?.id ?? null;
      });
    })();

    organizationsRequestRef.current = request;
    try {
      await request;
    } finally {
      organizationsRequestRef.current = null;
    }
  }, [session?.access_token, user]);

  const refreshProjects = useCallback(
    async (organizationId?: string | null) => {
      const targetOrganizationId = organizationId ?? selectedOrganizationIdState;

      if (!user || !session?.access_token) {
        setProjects([]);
        setSelectedProjectIdState(null);
        return;
      }

      if (!targetOrganizationId) {
        setProjects([]);
        return;
      }

      const now = Date.now();
      if (
        projectsRequestRef.current.promise &&
        projectsRequestRef.current.key === targetOrganizationId
      ) {
        return projectsRequestRef.current.promise;
      }
      if (
        projectsRequestRef.current.key === targetOrganizationId &&
        now - projectsRequestRef.current.startedAt < WORKSPACE_REFRESH_COOLDOWN_MS
      ) {
        return;
      }

      const request = (async () => {
        const allRows = await fetchProjectList(session.access_token);
        const nextProjects = sortByName(allRows.filter((project) => project.organization_id === targetOrganizationId));
        setProjects(nextProjects);
        setSelectedProjectIdState((current) => {
          const preferredProjectId = current ?? cachedWorkspaceRef.current.projectId;
          if (
            preferredProjectId &&
            nextProjects.some((project) => project.id === preferredProjectId)
          ) {
            return preferredProjectId;
          }
          return nextProjects[0]?.id ?? null;
        });
      })();

      projectsRequestRef.current = {
        key: targetOrganizationId,
        startedAt: now,
        promise: request,
      };

      try {
        await request;
      } finally {
        if (projectsRequestRef.current.key === targetOrganizationId) {
          projectsRequestRef.current.promise = null;
        }
      }
    },
    [fetchProjectList, selectedOrganizationIdState, session?.access_token, user]
  );

  const refreshAllProjects = useCallback(async () => {
    if (!user || !session?.access_token) {
      setAllProjects([]);
      setAllProjectsLoading(false);
      setAllProjectsLoadAttempted(true);
      return;
    }

    const now = Date.now();
    if (allProjectsRequestRef.current.promise) {
      return allProjectsRequestRef.current.promise;
    }
    if (now - allProjectsRequestRef.current.startedAt < WORKSPACE_REFRESH_COOLDOWN_MS) {
      return;
    }

    const request = (async () => {
      setAllProjects(sortByName(await fetchProjectList(session.access_token)));
      setWorkspaceLoadError(null);
    })();

    setAllProjectsLoading(true);
    setWorkspaceLoadError(null);
    allProjectsRequestRef.current = {
      startedAt: now,
      promise: request,
    };

    try {
      await request;
    } catch (error) {
      setWorkspaceLoadError(
        error instanceof Error ? error.message : "Failed to load repositories."
      );
      throw error;
    } finally {
      allProjectsRequestRef.current.promise = null;
      setAllProjectsLoading(false);
      setAllProjectsLoadAttempted(true);
    }
  }, [fetchProjectList, session?.access_token, user]);

  const refreshFolders = useCallback(async () => {
    if (!user || !session?.access_token || !selectedProjectIdState) {
      setFolders([]);
      setSelectedFolderIdState("all");
      return;
    }

    const now = Date.now();
    if (
      foldersRequestRef.current.promise &&
      foldersRequestRef.current.key === selectedProjectIdState
    ) {
      return foldersRequestRef.current.promise;
    }
    if (
      foldersRequestRef.current.key === selectedProjectIdState &&
      now - foldersRequestRef.current.startedAt < WORKSPACE_REFRESH_COOLDOWN_MS
    ) {
      return;
    }

    const request = (async () => {
      const allRows = await fetchFolderList(session.access_token);
      const nextFolders = sortByName(allRows.filter((folder) => folder.project_id === selectedProjectIdState));
      setFolders(nextFolders);
      setSelectedFolderIdState((current) =>
        current === "all" || nextFolders.some((folder) => folder.id === current)
          ? current
          : "all"
      );
    })();

    foldersRequestRef.current = {
      key: selectedProjectIdState,
      startedAt: now,
      promise: request,
    };

    try {
      await request;
    } finally {
      if (foldersRequestRef.current.key === selectedProjectIdState) {
        foldersRequestRef.current.promise = null;
      }
    }
  }, [fetchFolderList, selectedProjectIdState, session?.access_token, user]);

  const refreshAllFolders = useCallback(async () => {
    if (!user || !session?.access_token) {
      setAllFolders([]);
      return;
    }

    const now = Date.now();
    if (allFoldersRequestRef.current.promise) {
      return allFoldersRequestRef.current.promise;
    }
    if (now - allFoldersRequestRef.current.startedAt < WORKSPACE_REFRESH_COOLDOWN_MS) {
      return;
    }

    const request = (async () => {
      setAllFolders(sortByName(await fetchFolderList(session.access_token)));
    })();

    allFoldersRequestRef.current = {
      startedAt: now,
      promise: request,
    };

    try {
      await request;
    } finally {
      allFoldersRequestRef.current.promise = null;
    }
  }, [fetchFolderList, session?.access_token, user]);

  const createOrganization = useCallback(
    async (name: string, type: WorkspaceOrganizationRow["type"]) => {
      if (!user || !session?.access_token) {
        throw new Error("Sign in before creating workspaces.");
      }

      const response = await fetch("/api/workspace/organizations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ name, type }),
      });

      const payload = (await response.json()) as {
        organization?: WorkspaceOrganizationRow;
        error?: string;
      };

      if (!response.ok || !payload.organization) {
        throw new Error(payload.error ?? "Failed to create workspace.");
      }

      setOrganizations((current) =>
        sortByName([
          payload.organization!,
          ...current.filter((organization) => organization.id !== payload.organization!.id),
        ])
      );
      setSelectedOrganizationIdState(payload.organization.id);
      profileDirtyRef.current = true;
      setProfile((current) => ({
        ...current,
        name: payload.organization!.name,
        updatedAt: new Date().toISOString(),
      }));
      return payload.organization;
    },
    [session?.access_token, user]
  );

  const createProject = useCallback(
    async (
      name: string,
      options?: {
        organizationId?: string | null;
        description?: string | null;
        analysisProfile?: ProjectAnalysisProfile;
      }
    ) => {
      const organizationId =
        options?.organizationId ?? selectedOrganizationIdState ?? null;

      if (!user || !session?.access_token || !organizationId) {
        throw new Error("A project owner is required before creating projects.");
      }

      const response = await fetch("/api/workspace/projects", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          organizationId,
          name,
          description: options?.description ?? null,
          analysisProfile: options?.analysisProfile,
        }),
      });

      const payload = (await response.json()) as {
        project?: WorkspaceProjectRow;
        error?: string;
      };

      if (!response.ok || !payload.project) {
        throw new Error(payload.error ?? "Failed to create project.");
      }

      setProjects((current) =>
        sortByName([
          payload.project!,
          ...current.filter((project) => project.id !== payload.project!.id),
        ])
      );
      setAllProjects((current) =>
        sortByName([
          payload.project!,
          ...current.filter((project) => project.id !== payload.project!.id),
        ])
      );
      setSelectedProjectIdState(payload.project.id);
      return payload.project;
    },
    [selectedOrganizationIdState, session?.access_token, user]
  );

  const createFolder = useCallback(
    async (folderName: string) => {
      if (!user || !session?.access_token || !selectedProjectIdState) {
        throw new Error("Choose a project before creating folders.");
      }

      const response = await fetch("/api/workspace/folders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          name: folderName,
          projectId: selectedProjectIdState,
        }),
      });

      const payload = (await response.json()) as {
        folder?: ResearchFolderRow;
        error?: string;
      };

      if (!response.ok || !payload.folder) {
        throw new Error(payload.error ?? "Failed to create folder.");
      }

      setFolders((current) =>
        sortByName([
          payload.folder!,
          ...current.filter((folder) => folder.id !== payload.folder!.id),
        ])
      );
      setAllFolders((current) =>
        sortByName([
          payload.folder!,
          ...current.filter((folder) => folder.id !== payload.folder!.id),
        ])
      );
      setSelectedFolderIdState(payload.folder.id);
      return payload.folder;
    },
    [selectedProjectIdState, session?.access_token, user]
  );

  const renameProject = useCallback(
    async (projectId: string, name: string, description?: string | null) => {
      if (!user || !session?.access_token) {
        throw new Error("Sign in before renaming projects.");
      }

      const response = await fetch("/api/workspace/projects", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify(
          description === undefined ? { projectId, name } : { projectId, name, description }
        ),
      });

      const payload = (await response.json()) as {
        project?: WorkspaceProjectRow;
        error?: string;
      };

      if (!response.ok || !payload.project) {
        throw new Error(payload.error ?? "Failed to rename project.");
      }

      setProjects((current) =>
        sortByName(current.map((project) => (project.id === projectId ? payload.project! : project)))
      );
      setAllProjects((current) =>
        sortByName(current.map((project) => (project.id === projectId ? payload.project! : project)))
      );
      return payload.project;
    },
    [session?.access_token, user]
  );

  const updateProjectAnalysisProfile = useCallback(
    async (projectId: string, analysisProfile: ProjectAnalysisProfile) => {
      if (!user || !session?.access_token) {
        throw new Error("Sign in before changing repository analysis settings.");
      }
      const current = allProjects.find((project) => project.id === projectId)
        ?? projects.find((project) => project.id === projectId);
      if (!current) throw new Error("Repository not found.");

      const response = await fetch(
        `/api/workspace/projects/${encodeURIComponent(projectId)}/analysis-profile`,
        {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ analysisProfile }),
        }
      );
      const payload = (await response.json()) as { project?: WorkspaceProjectRow; error?: string };
      if (!response.ok || !payload.project) {
        throw new Error(payload.error ?? "Failed to update analysis profile.");
      }
      const project = payload.project;
      setProjects((items) => sortByName(items.map((item) => item.id === projectId ? project : item)));
      setAllProjects((items) => sortByName(items.map((item) => item.id === projectId ? project : item)));
      return project;
    },
    [allProjects, projects, session?.access_token, user]
  );

  const renameFolder = useCallback(
    async (folderId: string, name: string) => {
      if (!user || !session?.access_token) {
        throw new Error("Sign in before renaming folders.");
      }

      const response = await fetch("/api/workspace/folders", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ folderId, name }),
      });

      const payload = (await response.json()) as {
        folder?: ResearchFolderRow;
        error?: string;
      };

      if (!response.ok || !payload.folder) {
        throw new Error(payload.error ?? "Failed to rename folder.");
      }

      setFolders((current) =>
        sortByName(current.map((folder) => (folder.id === folderId ? payload.folder! : folder)))
      );
      setAllFolders((current) =>
        sortByName(current.map((folder) => (folder.id === folderId ? payload.folder! : folder)))
      );
      return payload.folder;
    },
    [session?.access_token, user]
  );

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    refreshOrganizations().catch(() => {
      setOrganizations([]);
    });
  }, [hydrated, refreshOrganizations, user]);

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    refreshProjects().catch(() => {
      setProjects([]);
    });
  }, [hydrated, refreshProjects, selectedOrganizationIdState, user]);

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    refreshAllProjects().catch(() => {
      // Preserve the explicit load error. An API failure is not an empty
      // repository account.
    });
  }, [hydrated, refreshAllProjects, user]);

  useEffect(() => {
    if (!selectedProjectIdState || allProjects.length === 0) {
      return;
    }

    const matchingProject = allProjects.find(
      (project) => project.id === selectedProjectIdState
    );
    if (!matchingProject) {
      return;
    }

    setSelectedOrganizationIdState((current) =>
      current === matchingProject.organization_id
        ? current
        : matchingProject.organization_id
    );
    setProjects((current) =>
      current.some((project) => project.id === matchingProject.id)
        ? current
        : sortByName(
            allProjects.filter(
              (project) =>
                project.organization_id === matchingProject.organization_id
            )
          )
    );
  }, [allProjects, selectedProjectIdState]);

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    refreshFolders().catch(() => {
      setFolders([]);
    });
  }, [hydrated, refreshFolders, selectedProjectIdState, user]);

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    refreshAllFolders().catch(() => {
      setAllFolders([]);
    });
  }, [hydrated, refreshAllFolders, user]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    if (!analysisSession || analysisSession.runIds.length === 0) {
      window.localStorage.removeItem(ANALYSIS_SESSION_STORAGE_KEY);
      return;
    }

    window.localStorage.setItem(
      ANALYSIS_SESSION_STORAGE_KEY,
      JSON.stringify(analysisSession)
    );
  }, [analysisSession]);

  useEffect(() => {
    if (!hydrated || !user) {
      return;
    }

    if (!profileDirtyRef.current) {
      return;
    }

    profileDirtyRef.current = false;
    saveWorkspaceProfileRemote(profile).catch(() => {
      // The local profile still persists in localStorage, so the workspace
      // remains usable even if the remote sync fails temporarily.
    });
  }, [hydrated, profile, saveWorkspaceProfileRemote, user]);

  const currentOrganization =
    organizations.find((organization) => organization.id === selectedOrganizationIdState) ??
    null;
  const currentProject =
    projects.find((project) => project.id === selectedProjectIdState) ??
    allProjects.find((project) => project.id === selectedProjectIdState) ??
    null;
  const workspaceLoading = !hydrated || Boolean(user && !allProjectsLoadAttempted);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      profile,
      hydrated,
      profileFromAccount,
      workspaceLoading,
      workspaceLoadError,
      analysisSession,
      organizations,
      projects,
      allProjects,
      folders,
      allFolders,
      currentOrganization,
      currentProject,
      currentProjectReadOnly: currentProject?.can_edit === false,
      selectedOrganizationId: selectedOrganizationIdState,
      selectedProjectId: selectedProjectIdState,
      selectedFolderId,
      selectedYears,
      selectedTracks,
      searchQuery,
      filtersLoadedFor: filtersProjectId,
      hasActiveProject: Boolean(currentProject),
      updateProfile: (updates) => {
        profileDirtyRef.current = true;
        setProfile((current) => ({
          ...current,
          ...updates,
          updatedAt: new Date().toISOString(),
        }));
      },
      resetProfile: () => {
        profileDirtyRef.current = true;
        // Pinned chats are not part of the research profile being reset.
        setProfile((current) => ({
          ...DEFAULT_WORKSPACE_PROFILE,
          ...(current.pinnedChatThreadIds ? { pinnedChatThreadIds: current.pinnedChatThreadIds } : {}),
          updatedAt: new Date().toISOString(),
        }));
      },
      startAnalysisSession: (runs, options) => {
        const runIds = runs.map((run) => run.id).filter(Boolean);
        if (runIds.length === 0) {
          return;
        }

        // A new batch joins the one being followed instead of replacing it,
        // which used to lose track of a batch still running.
        setAnalysisSession((current) => ({
          runIds: current && !analysisSessionExpired(current.startedAt)
            ? mergeFollowedRunIds(current.runIds, runIds)
            : mergeFollowedRunIds([], runIds),
          folderJobId: options?.folderJob?.id ?? null,
          folderId: options?.folderId ?? null,
          sourceKind: options?.sourceKind ?? "pdf-upload",
          folder: options?.folder ?? "Repository",
          minimized: false,
          startedAt: new Date().toISOString(),
        }));
      },
      setAnalysisMinimized: (minimized) => {
        setAnalysisSession((current) =>
          current ? { ...current, minimized } : current
        );
      },
      removeAnalysisRunIds: (runIds) => {
        const idsToRemove = new Set(runIds);
        if (idsToRemove.size === 0) {
          return;
        }

        setAnalysisSession((current) => {
          if (!current) {
            return current;
          }

          const nextRunIds = current.runIds.filter((runId) => !idsToRemove.has(runId));
          if (nextRunIds.length === 0) {
            return null;
          }

          return {
            ...current,
            runIds: nextRunIds,
          };
        });
      },
      clearAnalysisSession: () => {
        setAnalysisSession(null);
      },
      setSelectedOrganizationId: (organizationId) => {
        const projectSource = allProjects.length > 0 ? allProjects : projects;
        const nextProjects = organizationId
          ? sortByName(
              projectSource.filter(
                (project) => project.organization_id === organizationId
              )
            )
          : [];

        if (typeof window !== "undefined") {
          if (organizationId) {
            window.localStorage.setItem(
              WORKSPACE_ORGANIZATION_STORAGE_KEY,
              organizationId
            );
          } else {
            window.localStorage.removeItem(WORKSPACE_ORGANIZATION_STORAGE_KEY);
          }
        }

        setProjects(nextProjects);
        setSelectedOrganizationIdState(organizationId);
        setSelectedProjectIdState((currentProjectId) =>
          currentProjectId && nextProjects.some((project) => project.id === currentProjectId)
            ? currentProjectId
            : null
        );
        setSelectedFolderIdState("all");
      },
      setSelectedProjectId: (projectId) => {
        const matchingProject =
          allProjects.find((project) => project.id === projectId) ??
          projects.find((project) => project.id === projectId) ??
          null;

        if (matchingProject) {
          if (typeof window !== "undefined") {
            window.localStorage.setItem(
              WORKSPACE_ORGANIZATION_STORAGE_KEY,
              matchingProject.organization_id
            );
          }

          const projectSource = allProjects.length > 0 ? allProjects : projects;
          const folderSource = allFolders.length > 0 ? allFolders : folders;

          setSelectedOrganizationIdState(matchingProject.organization_id);
          setProjects(
            sortByName(
              projectSource.filter(
                (project) =>
                  project.organization_id === matchingProject.organization_id
              )
            )
          );
          setFolders(
            sortByName(
              folderSource.filter((folder) => folder.project_id === matchingProject.id)
            )
          );
        } else if (!projectId) {
          setFolders([]);
        }

        if (typeof window !== "undefined") {
          if (projectId) {
            window.localStorage.setItem(WORKSPACE_PROJECT_STORAGE_KEY, projectId);
          } else {
            window.localStorage.removeItem(WORKSPACE_PROJECT_STORAGE_KEY);
          }
        }

        setSelectedProjectIdState(projectId);
        setSelectedFolderIdState("all");
      },
      setSelectedFolderId: (folderId) => {
        setSelectedFolderIdState(folderId || "all");
      },
      setSelectedYears: (years) => {
        setSelectedYearsState([...new Set(years.filter(Boolean))].sort());
      },
      setSelectedTracks: (tracks) => {
        const nextTracks = [...new Set(tracks.filter(Boolean))];
        setSelectedTracksState(nextTracks.length > 0 ? nextTracks : [...TRACK_COLS]);
      },
      setSearchQuery: (nextSearchQuery) => {
        setSearchQueryState(nextSearchQuery);
      },
      resetWorkspaceFilters: () => {
        setSelectedFolderIdState("all");
        setSelectedYearsState([]);
        setSelectedTracksState([...TRACK_COLS]);
        setSearchQueryState("");
      },
      refreshOrganizations,
      refreshAllProjects,
      refreshProjects,
      refreshFolders,
      createOrganization,
      createProject,
      updateProjectAnalysisProfile,
      createFolder,
      renameProject,
      renameFolder,
    }),
    [
      analysisSession,
      createFolder,
      createOrganization,
      createProject,
      updateProjectAnalysisProfile,
      currentOrganization,
      currentProject,
      filtersProjectId,
      renameFolder,
      renameProject,
      allFolders,
      allProjects,
      folders,
      hydrated,
      organizations,
      profile,
      profileFromAccount,
      projects,
      refreshFolders,
      refreshOrganizations,
      refreshAllProjects,
      refreshProjects,
      searchQuery,
      selectedFolderId,
      selectedOrganizationIdState,
      selectedProjectIdState,
      selectedTracks,
      selectedYears,
      workspaceLoading,
      workspaceLoadError,
    ]
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspaceProfile(): WorkspaceContextValue {
  const context = useContext(WorkspaceContext);
  if (!context) {
    throw new Error("useWorkspaceProfile must be used within WorkspaceProvider.");
  }

  return context;
}
