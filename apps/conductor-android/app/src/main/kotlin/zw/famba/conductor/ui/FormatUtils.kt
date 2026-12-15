package zw.famba.conductor.ui

import zw.famba.conductor.data.BusStopDto
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

val HARARE_ZONE: ZoneId = ZoneId.of("Africa/Harare")

private val TIME_12H_FMT = DateTimeFormatter.ofPattern("hh:mm a", Locale.US)
private val DAY_HEADER_FMT = DateTimeFormatter.ofPattern("EEE, d MMM", Locale.US)
private val FULL_DAY_FMT = DateTimeFormatter.ofPattern("EEE, d MMM yyyy", Locale.US)

data class RouteEndpoints(
  val origin: String,
  val destination: String,
  val originTerminal: String? = null,
  val destinationTerminal: String? = null,
)

data class ParsedStopLabel(
  val city: String,
  val terminal: String? = null,
)

fun todayHarareDate(): LocalDate = LocalDate.now(HARARE_ZONE)

fun parseServiceDate(raw: String?): LocalDate? {
  if (raw.isNullOrBlank()) return null
  val datePart = raw.trim().take(10)
  return runCatching { LocalDate.parse(datePart) }.getOrNull()
}

fun formatHarareTime(iso: String?): String {
  if (iso.isNullOrBlank()) return "--:--"
  return runCatching {
    Instant.parse(iso.trim()).atZone(HARARE_ZONE).format(TIME_12H_FMT)
  }.getOrElse {
    iso.take(16).substringAfter("T", iso)
  }
}

fun formatDurationLabel(departureIso: String?, arrivalIso: String?): String? {
  if (departureIso.isNullOrBlank() || arrivalIso.isNullOrBlank()) return null
  return runCatching {
    val mins = Duration.between(Instant.parse(departureIso.trim()), Instant.parse(arrivalIso.trim())).toMinutes()
    if (mins <= 0) return null
    val h = mins / 60
    val m = mins % 60
    when {
      h > 0 && m > 0 -> "${h}h ${m.toString().padStart(2, '0')}m"
      h > 0 -> "${h}h 00m"
      else -> "${m}m"
    }
  }.getOrNull()
}

fun formatDayHeader(date: LocalDate): String = date.format(DAY_HEADER_FMT)

fun formatFullDay(date: LocalDate): String = date.format(FULL_DAY_FMT)

fun formatRelativeDateBadge(date: LocalDate?, today: LocalDate = todayHarareDate()): String {
  if (date == null) return "Scheduled"
  return when (date) {
    today -> "Today • ${formatDayHeader(date)}"
    today.plusDays(1) -> "Tomorrow • ${formatDayHeader(date)}"
    today.minusDays(1) -> "Yesterday • ${formatDayHeader(date)}"
    else -> formatDayHeader(date)
  }
}

fun formatShortDayPrefix(date: LocalDate?, today: LocalDate = todayHarareDate()): String {
  if (date == null) return ""
  return when (date) {
    today -> "Today"
    today.plusDays(1) -> "Tomorrow"
    today.minusDays(1) -> "Yesterday"
    else -> formatDayHeader(date)
  }
}

/**
 * Strips OEM-broken arrow glyphs (which render as `'n` on some devices) and removes
 * redundant all-caps verdict prefixes already displayed in the big headline.
 */
fun sanitizeDisplayText(raw: String?): String {
  if (raw.isNullOrBlank()) return ""
  return raw
    .replace(Regex("""^(?:WRONG BUS / TRIP|WRONG BUS / DATE|DUPLICATE TICKET)\s*[—–-]\s*""", RegexOption.IGNORE_CASE), "")
    .replace(Regex("""\s*(?:→|->|â†’)\s*"""), " to ")
    .replace(Regex("""\s*\(FMB-[A-Z0-9-]+\)"""), "")
    .trim()
}

/**
 * Formats an expected ticket departure into an unmistakable, human-friendly schedule string
 * like "Tomorrow • Wed, 16 Dec • 06:00 AM CAT". Falls back to parsing FMB-YYMMDD-HHMM codes
 * if only a trip code is present.
 */
fun formatExpectedSchedule(
  departureIso: String?,
  serviceDate: String? = null,
  tripCode: String? = null,
  today: LocalDate = todayHarareDate(),
): String? {
  if (!departureIso.isNullOrBlank()) {
    val zoned = runCatching { Instant.parse(departureIso.trim()).atZone(HARARE_ZONE) }.getOrNull()
    if (zoned != null) {
      val dateLabel = formatRelativeDateBadge(zoned.toLocalDate(), today)
      val timeLabel = zoned.format(TIME_12H_FMT)
      return "$dateLabel • $timeLabel CAT"
    }
  }

  val parsedDate = parseServiceDate(serviceDate)
  if (parsedDate != null) {
    return formatRelativeDateBadge(parsedDate, today)
  }

  // Fallback for legacy responses carrying only FMB-YYMMDD-HHMM-... trip code
  val codeMatch = Regex("""FMB-(\d{2})(\d{2})(\d{2})-(\d{2})(\d{2})""").find(tripCode.orEmpty())
  if (codeMatch != null) {
    val (yy, mm, dd, hh, min) = codeMatch.destructured
    val date = runCatching { LocalDate.of(2000 + yy.toInt(), mm.toInt(), dd.toInt()) }.getOrNull()
    val hour24 = hh.toIntOrNull() ?: 0
    val amPm = if (hour24 >= 12) "PM" else "AM"
    val hour12 = when {
      hour24 == 0 -> 12
      hour24 > 12 -> hour24 - 12
      else -> hour24
    }
    val timeStr = "${hour12.toString().padStart(2, '0')}:$min $amPm CAT"
    return if (date != null) "${formatRelativeDateBadge(date, today)} • $timeStr" else timeStr
  }

  return null
}

/**
 * Splits a combined stop label like "Harare (Roadport Terminal)" into
 * city="Harare" and terminal="Roadport Terminal" so UI rows stay crisp on 360dp phones.
 */
fun parseStopLabel(raw: String?): ParsedStopLabel {
  val clean = (raw ?: "").trim()
  if (clean.isEmpty()) return ParsedStopLabel(city = "")
  val openIdx = clean.indexOf('(')
  val closeIdx = clean.lastIndexOf(')')
  if (openIdx > 0 && closeIdx > openIdx) {
    val city = clean.substring(0, openIdx).trim()
    val terminal = clean.substring(openIdx + 1, closeIdx).trim().ifBlank { null }
    if (city.isNotEmpty()) {
      return ParsedStopLabel(city = city, terminal = terminal)
    }
  }
  return ParsedStopLabel(city = clean, terminal = null)
}

/**
 * Safely splits route endpoints using structured stop records first, falling back to
 * normalizing any arrow/mojibake separator so OEM fonts never render garbled arrows.
 */
fun extractRouteEndpoints(routeName: String?, stops: List<BusStopDto>): RouteEndpoints {
  val sortedStops = stops.sortedBy { it.stopOrder }
  if (sortedStops.size >= 2) {
    val first = sortedStops.first()
    val last = sortedStops.last()
    val originParsed = parseStopLabel(first.displayName)
    val destParsed = parseStopLabel(last.displayName)
    val origin = originParsed.city.ifBlank { "Origin" }
    val dest = destParsed.city.ifBlank { "Destination" }
    return RouteEndpoints(
      origin = origin,
      destination = dest,
      originTerminal = (first.boardingPoint ?: originParsed.terminal)?.takeIf {
        it.isNotBlank() && !it.equals(origin, ignoreCase = true)
      },
      destinationTerminal = (last.boardingPoint ?: destParsed.terminal)?.takeIf {
        it.isNotBlank() && !it.equals(dest, ignoreCase = true)
      },
    )
  }

  val clean = (routeName ?: "").trim()
  if (clean.isNotEmpty()) {
    val separators = listOf("→", "->", "—", "–", " to ", " TO ", " - ", "â†’")
    for (sep in separators) {
      if (clean.contains(sep)) {
        val parts = clean.split(sep, limit = 2).map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.size == 2) {
          val p0 = parseStopLabel(parts[0])
          val p1 = parseStopLabel(parts[1])
          return RouteEndpoints(
            origin = p0.city,
            destination = p1.city,
            originTerminal = p0.terminal,
            destinationTerminal = p1.terminal,
          )
        }
      }
    }
    val p = parseStopLabel(clean)
    return RouteEndpoints(origin = p.city, destination = "", originTerminal = p.terminal)
  }
  return RouteEndpoints(origin = "Scheduled Route", destination = "")
}
