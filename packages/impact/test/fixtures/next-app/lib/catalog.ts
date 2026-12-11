import data from './products.json';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export const products: Product[] = data;
