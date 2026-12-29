package android.text;

/**
 * For the JVM tests alone, whose android.jar answers no call: what Capacitor's logger asks of it as a plugin tells the
 * page something (SatoriRequestsTest).
 */
public class TextUtils {
    public static String join(CharSequence delimiter, Object[] tokens) {
        StringBuilder joined = new StringBuilder();
        for (Object token : tokens) joined.append(joined.length() == 0 ? "" : delimiter).append(token);
        return joined.toString();
    }
}
