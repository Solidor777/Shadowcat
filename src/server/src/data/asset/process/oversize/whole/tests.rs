use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Four threads ask for a turn at once. Each decode waits until all four have asked, so a decode
/// that overlapped another would show: without the lock all four would be inside together.
#[test]
fn whole_image_decodes_run_one_at_a_time() {
    const THREADS: usize = 4;
    let asked = Arc::new(AtomicUsize::new(0));
    let inside = Arc::new(AtomicUsize::new(0));
    let most_inside = Arc::new(AtomicUsize::new(0));
    let handles: Vec<_> = (0..THREADS)
        .map(|_| {
            let (asked, inside, most_inside) = (asked.clone(), inside.clone(), most_inside.clone());
            std::thread::spawn(move || {
                asked.fetch_add(1, Ordering::SeqCst);
                exclusive(|| {
                    let now = inside.fetch_add(1, Ordering::SeqCst) + 1;
                    most_inside.fetch_max(now, Ordering::SeqCst);
                    while asked.load(Ordering::SeqCst) < THREADS {
                        std::thread::yield_now();
                    }
                    inside.fetch_sub(1, Ordering::SeqCst);
                });
            })
        })
        .collect();
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(most_inside.load(Ordering::SeqCst), 1);
}
