'use client';

import { useParams } from 'next/navigation';
import { RecipeEditor } from '../../../../../components/manufacturing/recipe-editor';

export default function RecipePage() {
  const { id } = useParams<{ id: string }>();
  return <RecipeEditor key={id} id={id} />;
}
