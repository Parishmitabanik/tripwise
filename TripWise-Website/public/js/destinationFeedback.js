// Destination page: opening the page is a click on this destination (arm)
// for the learning model.
document.addEventListener("DOMContentLoaded", () => {
    const rating = document.querySelector(".detail-information [data-rating-destination]");
    if (!rating || !window.TripWiseFeedback) return;

    const destinationId = rating.dataset.ratingDestination;

    // ?rec=<id> means the user came from a recommendation list, so the model can
    // also learn which context led to this click.
    const recId = new URLSearchParams(window.location.search).get("rec");
    window.TripWiseFeedback.send("click", destinationId, { recId });

    // Remove ?rec from the address bar so a refresh or shared link is not a second click.
    if (recId && window.history.replaceState) {
        const url = new URL(window.location.href);
        url.searchParams.delete("rec");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
});
