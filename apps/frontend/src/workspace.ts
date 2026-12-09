import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Overview, Project } from '@queueforge/shared';
import { api, type Session } from './api';
import { demoOverview } from './demo';

export interface Workspace {
  project: Project | undefined;
  session: Session | null;
  demo: boolean;
  openProject: () => void;
  notify: (message: string) => void;
}
export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('Workspace is missing');
  return value;
}

export const projectPath = (projectId: string, path: string) => '/projects/' + projectId + path;
export const overviewKey = (projectId?: string) => ['overview', projectId ?? 'demo'] as const;

export function useOverview() {
  const { demo, project } = useWorkspace();
  const id = project?._id;
  return useQuery({
    queryKey: overviewKey(id),
    enabled: demo || !!id,
    initialData: demo ? demoOverview : undefined,
    queryFn: () => demo ? demoOverview : api<Overview>(projectPath(id!, '/overview')),
  });
}
