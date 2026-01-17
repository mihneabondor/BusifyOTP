# OpenTripPlanner Docker Image for Busify
FROM eclipse-temurin:21-jdk-jammy

# Install required tools
RUN apt-get update && apt-get install -y \
    wget \
    curl \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Set working directory
WORKDIR /otp

# Download OpenTripPlanner 2.5.0
RUN wget -q https://repo1.maven.org/maven2/org/opentripplanner/otp/2.5.0/otp-2.5.0-shaded.jar -O otp.jar

# Create directories
RUN mkdir -p /otp/data /otp/graphs /otp/logs

# Copy entrypoint script
COPY entrypoint.sh /otp/entrypoint.sh
RUN chmod +x /otp/entrypoint.sh

# Expose OTP API port
EXPOSE 8080

# Use entrypoint script that handles build vs serve
ENTRYPOINT ["/otp/entrypoint.sh"]
