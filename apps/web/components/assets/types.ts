export interface Category {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  method: 'straight_line' | 'declining_balance';
  usefulLifeMonths: number;
  assetAccountId: string;
  accumulatedAccountId: string;
  expenseAccountId: string;
}
export interface Asset {
  id: string;
  categoryId: string;
  branchId: string;
  code: string;
  name: string;
  status: 'active' | 'disposed';
  acquisitionDate: string;
  depreciationStart: string;
  method: Category['method'];
  usefulLifeMonths: number;
  monthsDepreciated: number;
  cost: string;
  salvageValue: string;
  accumulated: string;
}
export interface AssetDetail extends Asset {
  depreciation: { month: string; amount: string }[];
}
export interface Branch {
  id: string;
  nameAr: string;
  isActive: boolean;
}

export const METHOD: Record<Category['method'], string> = {
  straight_line: 'القسط الثابت',
  declining_balance: 'القسط المتناقص',
};
