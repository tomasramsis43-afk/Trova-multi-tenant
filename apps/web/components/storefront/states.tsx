import Link from 'next/link';

export function ClosedShop({ slug }: { slug: string }) {
  return (
    <div className="st-empty">
      <p>المتجر لا يستقبل طلبات حاليًا.</p>
      <Link className="st-btn st-btn-fill" href={`/s/${slug}`}>
        العودة للصفحة الرئيسية
      </Link>
    </div>
  );
}

export function Loading() {
  return (
    <div className="st-loading" role="status">
      <span className="st-spinner" aria-hidden="true" />
      <p>لحظات من فضلك، جارٍ فتح الصفحة.</p>
    </div>
  );
}
