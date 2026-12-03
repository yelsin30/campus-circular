# ==============================================================================
# Stage 1: Build Spring Boot JAR with Maven Wrapper on JDK 17 Alpine
# ==============================================================================
FROM eclipse-temurin:17-jdk-alpine AS build

WORKDIR /app

COPY mvnw pom.xml ./
COPY .mvn .mvn
RUN sed -i 's/\r$//' mvnw && chmod +x mvnw

COPY src src
RUN ./mvnw clean package -DskipTests

# ==============================================================================
# Stage 2: Lightweight JRE 17 Alpine runtime tuned for Render (512 MB RAM)
# ==============================================================================
FROM eclipse-temurin:17-jre-alpine

WORKDIR /app

COPY --from=build /app/target/*.jar app.jar

EXPOSE 8080

ENV JAVA_OPTS="-Xmx384m -XX:+UseSerialGC"

ENTRYPOINT ["sh", "-c", "java $JAVA_OPTS -Dserver.port=${PORT:-8080} -jar app.jar"]
