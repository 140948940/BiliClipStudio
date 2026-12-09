import type { AssDocument, ClipAsset, LiveRoomCard } from '../types/project';
import { createEmptyAssDocument } from './presetConfig';

/** 初始播放游标与区间种子（生产打包与纯净开发环境默认全空）。 */
export interface InitialPlaybackSeed {
  currentTimeSec: number;
  durationSec: number;
  markInSec: number | null;
  markOutSec: number | null;
}

/** 生产打包与纯净开发环境默认直播间列表：严格为空（零测试数据）。 */
export const INITIAL_LIVE_ROOMS: LiveRoomCard[] = [];

/** 生产打包与纯净开发环境默认切片列表：严格为空（零测试数据）。 */
export const INITIAL_CLIPS: ClipAsset[] = [];

/** 生产打包与纯净开发环境默认 ASS 文档：仅保留预置样式表，零测试字幕行。 */
export const INITIAL_ASS_DOCUMENT: AssDocument = createEmptyAssDocument();

/** 生产打包与纯净开发环境默认播放游标：全部归零。 */
export const INITIAL_PLAYBACK_SEED: InitialPlaybackSeed = {
  currentTimeSec: 0,
  durationSec: 0,
  markInSec: null,
  markOutSec: null,
};
