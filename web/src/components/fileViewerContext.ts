import { createContext, useContext } from "react";

export interface OpenFileRequest {
  path: string;
  line?: number;
  projectId?: string;
  baseDir?: string;
}

export interface FileViewerContextValue {
  openFile: (req: OpenFileRequest | string) => void;
  closeFile: () => void;
}

export const FileViewerContext = createContext<FileViewerContextValue>({
  openFile: () => {},
  closeFile: () => {},
});

export function useFileViewer(): FileViewerContextValue {
  return useContext(FileViewerContext);
}
