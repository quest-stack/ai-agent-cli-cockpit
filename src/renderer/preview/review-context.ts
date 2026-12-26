import { createContext } from "react";
import type { PreviewCapture, PreviewTarget } from "../../shared/preview";

export interface ReviewSource {
  tabId:string;
  sessionId?:string;
  remember:(path:string,notes:string[])=>void;
  target:PreviewTarget;
  capture:PreviewCapture;
}
export const ReviewContext=createContext<((source:ReviewSource)=>void)|null>(null);
