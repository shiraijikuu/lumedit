export interface BuiltinLutInfo {
  id: string;
  name: string;
  category: string;
  author: string;
  file: string;
  size: number;
}

export const lutManager = {
  list: (): BuiltinLutInfo[] => [],
  load: async (): Promise<never> => {
    throw new Error('LUT loading is not used by the editor restore regression test');
  },
};
